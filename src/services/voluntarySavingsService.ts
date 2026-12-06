import { apiFetch } from '../lib/apiClient';
import { DepositType } from './depositManagementService';
import { generateNextCompactRegister } from '../utils/receiptGenerator';

export interface AdditionalDepositProduct extends DepositType {
  frequency_label: string;
}

export interface ProductBalanceSummary {
  depositTypeId: string;
  code: string;
  name: string;
  frequency_type: string;
  can_be_withdrawn: boolean;
  balance: number;
}

export interface MemberAdditionalSavingsSummary {
  memberId: string;
  nrp: string;
  nama: string;
  status: string;
  bank_account_number?: string | null;
  totalAdditionalBalance: number;
  productBalances: Record<string, number>;
  products: ProductBalanceSummary[];
}

export interface MemberActiveLoanSummary {
  activeLoanCount: number;
  totalRemainingDebt: number;
}

export interface StatementEntry {
  id: string;
  date: string;
  referenceNo: string;
  description: string;
  paymentMethod: string;
  transactionType: string;
  credit: number;
  debit: number;
  runningBalance: number;
}

export interface MemberProductStatement {
  memberId: string;
  depositTypeId: string;
  memberDepositId: string | null;
  currentBalance: number;
  totalCredit: number;
  totalDebit: number;
  entries: StatementEntry[];
}

export interface RecordVoluntaryDepositPayload {
  memberId: string;
  depositTypeId: string;
  amount: number;
  paymentMethod: string;
  referenceNo?: string;
  notes?: string;
  userId?: string;
}

export interface RecordVoluntaryWithdrawalPayload {
  memberId: string;
  memberName: string;
  memberNrp: string;
  depositTypeId: string;
  depositTypeName: string;
  amount: number;
  paymentMethod: 'tunai' | 'transfer';
  bankAccountNumber?: string;
  referenceNo?: string;
  notes: string;
  userId?: string;
}

function isPokokProduct(dt: { code?: string; name?: string }): boolean {
  const code = String(dt.code || '').trim().toUpperCase();
  const name = String(dt.name || '').trim().toLowerCase();
  return code === 'POKOK' || code === 'SP' || name.includes('simpanan pokok') || name === 'pokok';
}

function isAdditionalFrequency(frequencyType?: string): boolean {
  const freq = String(frequencyType || '').trim().toLowerCase();
  return freq === 'voluntary' || freq === 'one_time' || freq === 'once';
}

function getFrequencyLabel(frequencyType?: string): string {
  const freq = String(frequencyType || '').trim().toLowerCase();
  if (freq === 'voluntary') return 'Ditambah Mandiri';
  if (freq === 'one_time' || freq === 'once') return 'Sekali di Awal';
  return frequencyType || '-';
}

interface DepositAccountApiRow {
  id: string;
  member_id: string;
  deposit_type_id: string;
  balance?: number;
}

interface DepositTransactionApiRow {
  id: string;
  member_deposit_id?: string | null;
  member_id?: string | null;
  deposit_type_id?: string | null;
  amount: number;
  transaction_type?: string | null;
  transaction_date?: string | null;
  created_at?: string | null;
  reference_no?: string | null;
  description?: string | null;
  payment_method?: string | null;
}

interface MemberApiRow {
  id: string;
  nrp?: string | null;
  nama?: string | null;
  status?: string | null;
  bank_account_number?: string | null;
}

function getTransactionSortTimestamp(tx: {
  transaction_date?: string | null;
  created_at?: string | null;
}): number {
  const raw = tx.transaction_date || tx.created_at || '';
  if (!raw) return 0;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : 0;
}

function compareTransactionsAsc(
  a: { id?: string; transaction_date?: string | null; created_at?: string | null },
  b: { id?: string; transaction_date?: string | null; created_at?: string | null }
): number {
  const diff = getTransactionSortTimestamp(a) - getTransactionSortTimestamp(b);
  if (diff !== 0) return diff;
  const createdCmp = String(a.created_at || '').localeCompare(String(b.created_at || ''));
  if (createdCmp !== 0) return createdCmp;
  return String(a.id || '').localeCompare(String(b.id || ''));
}

/**
 * Mengambil daftar produk simpanan aktif bertipe 'voluntary' atau 'one_time'
 * dengan mengecualikan Simpanan Pokok secara ketat.
 */
export async function getAdditionalDepositProducts(): Promise<AdditionalDepositProduct[]> {
  const res = await apiFetch<{ types?: DepositType[] }>('/api/deposits/types', {
    method: 'GET',
  });

  return (res?.types || [])
    .filter(
      (dt) =>
        dt.is_active !== false &&
        isAdditionalFrequency(dt.frequency_type) &&
        !isPokokProduct(dt)
    )
    .sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')))
    .map((dt) => ({
      ...dt,
      frequency_label: getFrequencyLabel(dt.frequency_type),
    }));
}

/**
 * Mengambil daftar seluruh anggota aktif beserta ringkasan
 * saldo bersih masing-masing produk simpanan tambahan.
 */
export async function getMembersWithAdditionalSavingsSummary(): Promise<{
  products: AdditionalDepositProduct[];
  members: MemberAdditionalSavingsSummary[];
}> {
  const [products, membersRes] = await Promise.all([
    getAdditionalDepositProducts(),
    apiFetch<{ members?: MemberApiRow[] }>('/api/members?status=aktif', {
      method: 'GET',
    }),
  ]);

  const membersRaw = [...(membersRes?.members || [])].sort((a, b) =>
    String(a.nama || '').localeCompare(String(b.nama || ''))
  );
  const productIdSet = new Set(products.map((p) => p.id));

  let accounts: DepositAccountApiRow[] = [];
  let transactions: DepositTransactionApiRow[] = [];

  if (productIdSet.size > 0) {
    const depositsRes = await apiFetch<{
      accounts?: DepositAccountApiRow[];
      transactions?: DepositTransactionApiRow[];
    }>('/api/deposits?view=all', { method: 'GET' });

    accounts = (depositsRes?.accounts || []).filter((acc) =>
      productIdSet.has(acc.deposit_type_id)
    );
    transactions = depositsRes?.transactions || [];
  }

  const accountById = new Map<string, DepositAccountApiRow>();
  for (const acc of accounts) {
    if (acc.id) {
      accountById.set(acc.id, acc);
    }
  }

  const netByAccountId = new Map<string, number>();
  const accountsWithTx = new Set<string>();
  const balanceByMemberProduct = new Map<string, number>();

  for (const tx of transactions) {
    const amt = Number(tx.amount || 0);
    const delta = tx.transaction_type === 'withdrawal' ? -amt : amt;
    const accId = tx.member_deposit_id || '';

    if (accId && accountById.has(accId)) {
      accountsWithTx.add(accId);
      netByAccountId.set(accId, (netByAccountId.get(accId) || 0) + delta);
    } else if (
      tx.member_id &&
      tx.deposit_type_id &&
      productIdSet.has(tx.deposit_type_id)
    ) {
      const key = `${tx.member_id}::${tx.deposit_type_id}`;
      balanceByMemberProduct.set(key, (balanceByMemberProduct.get(key) || 0) + delta);
    }
  }

  for (const acc of accounts) {
    const key = `${acc.member_id}::${acc.deposit_type_id}`;
    const accBalance = accountsWithTx.has(acc.id)
      ? netByAccountId.get(acc.id) || 0
      : Number(acc.balance ?? 0);
    balanceByMemberProduct.set(key, (balanceByMemberProduct.get(key) || 0) + accBalance);
  }

  const members: MemberAdditionalSavingsSummary[] = membersRaw.map((m) => {
    const productBalances: Record<string, number> = {};
    let totalAdditionalBalance = 0;

    const productSummaries: ProductBalanceSummary[] = products.map((prod) => {
      const bal = balanceByMemberProduct.get(`${m.id}::${prod.id}`) || 0;
      productBalances[prod.id] = bal;
      totalAdditionalBalance += bal;
      return {
        depositTypeId: prod.id,
        code: prod.code,
        name: prod.name,
        frequency_type: prod.frequency_type,
        can_be_withdrawn: Boolean(prod.can_be_withdrawn),
        balance: bal,
      };
    });

    return {
      memberId: m.id,
      nrp: m.nrp || '-',
      nama: m.nama || 'Tanpa Nama',
      status: m.status || 'aktif',
      bank_account_number: m.bank_account_number || null,
      totalAdditionalBalance,
      productBalances,
      products: productSummaries,
    };
  });

  return { products, members };
}

/**
 * Mengambil rekening koran lengkap per produk per anggota dengan saldo berjalan (running balance).
 */
export async function getMemberProductStatement(
  memberId: string,
  depositTypeId: string
): Promise<MemberProductStatement> {
  if (!memberId || !depositTypeId) {
    return {
      memberId,
      depositTypeId,
      memberDepositId: null,
      currentBalance: 0,
      totalCredit: 0,
      totalDebit: 0,
      entries: [],
    };
  }

  const params = new URLSearchParams({
    view: 'all',
    member_id: memberId,
    deposit_type_id: depositTypeId,
  });
  const res = await apiFetch<{
    accounts?: DepositAccountApiRow[];
    transactions?: DepositTransactionApiRow[];
  }>(`/api/deposits?${params.toString()}`, { method: 'GET' });

  const accounts = res?.accounts || [];
  const accountIds = accounts.map((a) => a.id).filter(Boolean);
  const rawTxs = res?.transactions || [];

  if (accountIds.length === 0 && rawTxs.length === 0) {
    return {
      memberId,
      depositTypeId,
      memberDepositId: null,
      currentBalance: 0,
      totalCredit: 0,
      totalDebit: 0,
      entries: [],
    };
  }

  const txs = [...rawTxs].sort(compareTransactionsAsc);

  let runningBalance = 0;
  let totalCredit = 0;
  let totalDebit = 0;

  const entries: StatementEntry[] = txs.map((tx) => {
    const amt = Number(tx.amount || 0);
    const isDeposit = !tx.transaction_type || tx.transaction_type === 'deposit';
    const credit = isDeposit ? amt : 0;
    const debit = isDeposit ? 0 : amt;
    runningBalance += credit - debit;
    totalCredit += credit;
    totalDebit += debit;

    return {
      id: tx.id,
      date: tx.transaction_date || tx.created_at || new Date().toISOString(),
      referenceNo: tx.reference_no || `TRX-${String(tx.id).slice(0, 8).toUpperCase()}`,
      description:
        tx.description || (isDeposit ? 'Setoran Simpanan Mandiri' : 'Penarikan Simpanan'),
      paymentMethod: tx.payment_method || '-',
      transactionType: tx.transaction_type || 'deposit',
      credit,
      debit,
      runningBalance,
    };
  });

  return {
    memberId,
    depositTypeId,
    memberDepositId: accountIds[0] ?? rawTxs[0]?.member_deposit_id ?? null,
    currentBalance: runningBalance,
    totalCredit,
    totalDebit,
    entries,
  };
}

/**
 * Mencatat setoran simpanan mandiri langsung melalui endpoint D1 `/api/deposits/transactions`.
 */
export async function recordVoluntaryDeposit(
  payload: RecordVoluntaryDepositPayload
): Promise<{ transactionId: string; referenceNo: string; memberDepositId: string }> {
  const amount = Math.round(Number(payload.amount || 0));
  if (!payload.memberId || !payload.depositTypeId) {
    throw new Error('Anggota dan produk simpanan wajib dipilih.');
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('Nominal setoran harus lebih besar dari 0.');
  }

  const now = new Date();
  const referenceNo =
    (payload.referenceNo || '').trim() ||
    (await generateNextCompactRegister({
      table: 'deposit_transactions',
      column: 'reference_no',
      prefix: 'KS',
      date: now,
    }));
  const description =
    (payload.notes || '').trim() ||
    `Setoran Mandiri (${payload.paymentMethod || 'Tunai'})`;

  const res = await apiFetch<{
    success?: boolean;
    transaction?: {
      id?: string;
      member_deposit_id?: string;
      reference_no?: string | null;
    } | null;
    account?: { id?: string } | null;
  }>('/api/deposits/transactions', {
    method: 'POST',
    body: JSON.stringify({
      transaction_type: 'deposit',
      member_id: payload.memberId,
      deposit_type_id: payload.depositTypeId,
      amount,
      payment_method: payload.paymentMethod || 'Tunai',
      reference_no: referenceNo,
      description,
      notes: payload.notes?.trim() || undefined,
    }),
  });

  const txId = String(res?.transaction?.id || referenceNo);
  const memberDepositId = String(
    res?.transaction?.member_deposit_id || res?.account?.id || ''
  );

  return {
    transactionId: txId,
    referenceNo: String(res?.transaction?.reference_no || referenceNo),
    memberDepositId,
  };
}

/**
 * Mengambil ringkasan pinjaman aktif anggota sebagai pengawasan silang sebelum pencairan simpanan.
 */
export async function getMemberActiveLoanSummary(
  memberId: string
): Promise<MemberActiveLoanSummary> {
  if (!memberId) {
    return { activeLoanCount: 0, totalRemainingDebt: 0 };
  }

  try {
    const res = await apiFetch<{
      loans?: Array<{
        id: string;
        sisa_pinjaman?: number;
        principal_amount?: number;
        amount?: number;
        status?: string;
      }>;
    }>(`/api/loans?member_id=${encodeURIComponent(memberId)}&status=ACTIVE`, {
      method: 'GET',
    });

    const rows = (res?.loans || []).filter(
      (row) => Number(row.sisa_pinjaman ?? 0) > 0
    );

    const totalRemainingDebt = rows.reduce((sum, row) => {
      const sisa = Number(row.sisa_pinjaman ?? row.principal_amount ?? row.amount ?? 0);
      return sum + Math.max(0, sisa);
    }, 0);

    return {
      activeLoanCount: rows.length,
      totalRemainingDebt,
    };
  } catch {
    return { activeLoanCount: 0, totalRemainingDebt: 0 };
  }
}

/**
 * Mencatat pencairan / penarikan simpanan tambahan via D1 `/api/deposits/transactions`
 * (server melakukan guard saldo atomik, mencatat `cash_flow` keluar, dan menulis `audit_logs`).
 */
export async function recordVoluntaryWithdrawal(
  payload: RecordVoluntaryWithdrawalPayload
): Promise<{ transactionId: string; referenceNo: string; memberDepositId: string }> {
  const amount = Math.round(Number(payload.amount || 0));
  if (!payload.memberId || !payload.depositTypeId) {
    throw new Error('Anggota dan produk simpanan wajib dipilih.');
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('Nominal pencairan harus lebih besar dari 0.');
  }
  if (!payload.notes || payload.notes.trim().length === 0) {
    throw new Error('Alasan / keperluan pencairan wajib diisi.');
  }

  const now = new Date();
  const finalRef =
    payload.referenceNo?.trim() ||
    (await generateNextCompactRegister({
      table: 'deposit_transactions',
      column: 'reference_no',
      prefix: 'KS',
      date: now,
    }));
  const methodLabel =
    payload.paymentMethod === 'transfer'
      ? `Transfer Bank${payload.bankAccountNumber ? ` (${payload.bankAccountNumber})` : ''}`
      : 'Tunai';
  const fullDescription = `Pencairan ${payload.depositTypeName} (${methodLabel}) - ${payload.notes.trim()}`;

  const res = await apiFetch<{
    success?: boolean;
    transaction?: {
      id?: string;
      member_deposit_id?: string;
      reference_no?: string | null;
    } | null;
    account?: { id?: string } | null;
  }>('/api/deposits/transactions', {
    method: 'POST',
    body: JSON.stringify({
      transaction_type: 'withdrawal',
      member_id: payload.memberId,
      deposit_type_id: payload.depositTypeId,
      amount,
      payment_method: payload.paymentMethod,
      reference_no: finalRef,
      description: fullDescription,
      notes: payload.notes.trim(),
      category: 'PENARIKAN_SIMPANAN',
    }),
  });

  const txId = String(res?.transaction?.id || finalRef);
  const memberDepositId = String(
    res?.transaction?.member_deposit_id || res?.account?.id || ''
  );

  return {
    transactionId: txId,
    referenceNo: String(res?.transaction?.reference_no || finalRef),
    memberDepositId,
  };
}
