// File: src/services/depositManagementService.ts
// Domain service untuk konfigurasi jenis simpanan, tagihan komitmen bulanan, dan mutasi setoran simpanan

import { supabase } from '../lib/supabaseClient';
import { apiFetch } from '../lib/apiClient';
import {
  getRateTiers,
  buildSavingsRateResolver,
  loadSavingsRateConfig,
  clearTierCache,
  normalizeDepositTypeCode,
  getMemberLebaranRates,
  resolveMemberSavingsRate
} from './savingsRateService';
import { getEffectivePeriodDateIso } from '../utils/depositCashFlowFormat';

function shouldFallback(e: any): boolean {
  if (!e) return false;
  const msg = String(e.message || "").toLowerCase();
  return e.code === "42P01" || msg.includes("schema cache") || msg.includes("fetch") || msg.includes("network") || msg.includes("failed to fetch");
}

export interface Simpanan {
  id: string;
  anggota_id: string;
  jenis_simpanan: 'pokok' | 'wajib';
  jumlah: number;
  tanggal: string;
}

export interface DepositType {
  id: string;
  code: string;
  name: string;
  frequency_type: 'one_time' | 'once' | 'monthly' | 'yearly' | 'voluntary' | string;
  default_amount: number;
  can_be_withdrawn: boolean;
  is_active: boolean;
  effective_amount?: number;
  rate_source?: 'tier' | 'master';
}

export interface MemberDeposit {
  id: string;
  member_id: string;
  deposit_type_id: string;
  is_terminated?: boolean;
  created_at?: string;
}

export interface DepositTransaction {
  id: string;
  member_deposit_id: string;
  amount: number;
  for_month?: number;
  for_year?: number;
  transaction_date?: string;
  transaction_type: string;
  description?: string;
  created_at?: string;
}

export interface MonthlyDepositCommitment {
  id?: string;
  member_deposit_id: string;
  member_id: string;
  deposit_type_id: string;
  deposit_name: string;
  commitment_amount: number;
  for_month: number | null;
  for_year: number | null;
  total_paid: number;
  remaining_balance: number;
  status: 'lunas' | 'belum_lunas' | string;
  expected_amount?: number;
  paid_amount?: number;
  anggota?: {
    nama: string;
    nrp: string;
    created_at?: string;
    status?: string;
    membership_status?: string;
  };
}

export async function getDepositTypes(): Promise<DepositType[]> {
  const res = await apiFetch<{ types?: DepositType[] }>('/api/deposits/types', {
    method: 'GET',
  });

  const depositTypes = (res?.types || []) as DepositType[];

  try {
    const today = new Date();
    const currentYear = today.getFullYear();
    const currentMonth = today.getMonth() + 1;
    const tiers = await getRateTiers(undefined, true);
    const { getRateForPeriod, hasActiveTier } = buildSavingsRateResolver(tiers, depositTypes);

    return depositTypes.map((dt) => {
      const codeOrName = dt.code || dt.name || '';
      const resolvedRate = getRateForPeriod(codeOrName, currentYear, currentMonth);
      const isTierActive = hasActiveTier(codeOrName, currentYear, currentMonth);

      return {
        ...dt,
        effective_amount: resolvedRate > 0 ? resolvedRate : dt.default_amount,
        rate_source: isTierActive ? 'tier' : 'master',
      };
    });
  } catch (err) {
    console.warn('Gagal menyinkronkan tarif bertingkat ke deposit_types:', err);
    return depositTypes.map((dt) => ({
      ...dt,
      effective_amount: dt.default_amount,
      rate_source: 'master',
    }));
  }
}

export async function addDepositType(depositType: Omit<DepositType, 'id'>): Promise<DepositType> {
  const { effective_amount: _ea, rate_source: _rs, ...dbPayload } = depositType as any;
  const res = await apiFetch<{ success?: boolean; type: DepositType }>('/api/deposits/types', {
    method: 'POST',
    body: JSON.stringify(dbPayload),
  });
  clearTierCache();
  return res.type;
}

export async function updateDepositType(id: string, updates: Partial<Omit<DepositType, 'id'>>): Promise<DepositType> {
  const { effective_amount: _ea, rate_source: _rs, ...dbUpdates } = updates as any;
  const res = await apiFetch<{ success?: boolean; type: DepositType }>('/api/deposits/types', {
    method: 'PUT',
    body: JSON.stringify({ id, ...dbUpdates }),
  });
  clearTierCache();
  return res.type;
}

export async function deleteDepositType(id: string): Promise<void> {
  await apiFetch<{ success?: boolean }>(`/api/deposits/types?id=${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export async function getMemberDeposits(memberId: string): Promise<MemberDeposit[]> {
  const res = await apiFetch<{ accounts?: MemberDeposit[] }>(
    `/api/deposits?view=accounts&member_id=${encodeURIComponent(memberId)}`,
    { method: 'GET' }
  );
  return (res?.accounts || []) as MemberDeposit[];
}

export async function ensureMandatoryDepositsAndEnroll(_memberId: string) {
  // Pada Cloudflare D1, akun member_deposits dibuat otomatis saat setoran pertama pada /api/deposits/transactions.
  return;
}

export async function getMemberDepositBills(memberId: string, month: number, year: number) {
  const dTypes = await getDepositTypes();
  const [tiers, memberLebaranRates, depositData] = await Promise.all([
    getRateTiers(undefined, true).catch(() => []),
    getMemberLebaranRates(memberId, true).catch(() => []),
    apiFetch<{ accounts?: MemberDeposit[]; transactions?: DepositTransaction[] }>(
      `/api/deposits?view=all&member_id=${encodeURIComponent(memberId)}`,
      { method: 'GET' }
    ).catch(() => ({ accounts: [], transactions: [] })),
  ]);
  const mDeposits = depositData.accounts || [];
  const txs = depositData.transactions || [];
  
  const bills = [];
  for (const dt of dTypes) {
    if (!dt.is_active) continue;
    if (String(dt.frequency_type || '').toLowerCase() === 'voluntary') continue;

    const md = mDeposits.find(m => m.deposit_type_id === dt.id) || {
      id: `mock-md-${dt.id}`,
      deposit_type_id: dt.id,
      member_id: memberId
    };

    const resolvedRate = resolveMemberSavingsRate(
      memberId,
      dt.code || dt.name || '',
      year,
      month,
      { globalTiers: tiers, depositTypes: dTypes, memberLebaranRates }
    );
    const targetAmount = resolvedRate > 0 ? resolvedRate : dt.default_amount;

    if (dt.frequency_type === 'one_time' || dt.frequency_type === 'once') {
      const totalPaid = txs.filter(tx => tx.member_deposit_id === md.id).reduce((sum, tx) => sum + tx.amount, 0);
      const remaining = targetAmount - totalPaid;
      if (remaining > 0) {
        bills.push({
          member_deposit_id: md.id,
          deposit_name: dt.name,
          remaining_balance: remaining
        });
      }
    } else if (dt.frequency_type === 'monthly') {
      const totalPaid = txs
        .filter(tx => tx.member_deposit_id === md.id && tx.for_month === month && tx.for_year === year)
        .reduce((sum, tx) => sum + tx.amount, 0);
      const remaining = targetAmount - totalPaid;
      if (remaining > 0) {
        bills.push({
          member_deposit_id: md.id,
          deposit_name: dt.name,
          remaining_balance: remaining
        });
      }
    }
  }
  return bills;
}

export async function addDepositTransaction(
  member_deposit_id: string, 
  amount: number, 
  for_month: number, 
  for_year: number, 
  transaction_type: string = 'deposit',
  description: string = 'Pembayaran cicilan simpanan'
) {
  const res = await apiFetch<{ success?: boolean; transaction: DepositTransaction }>(
    '/api/deposits/transactions',
    {
      method: 'POST',
      body: JSON.stringify({
        member_deposit_id,
        amount,
        for_month,
        for_year,
        period_month: for_month,
        period_year: for_year,
        transaction_date: getEffectivePeriodDateIso(for_year, for_month),
        transaction_type,
        description,
      }),
    }
  );
  return res.transaction;
}

export async function getMonthlyDepositCommitments(month?: number, year?: number): Promise<MonthlyDepositCommitment[]> {
  let query = supabase.from('monthly_deposit_commitments').select(`
    *,
    anggota!member_id (nama, nrp, created_at, status, membership_status)
  `);
  
  if (month) query = query.eq('for_month', month);
  if (year) query = query.eq('for_year', year);

  const { data, error } = await query;
  
  if (error) {
    if (shouldFallback(error)) {
      console.warn('View "monthly_deposit_commitments" does not exist yet. Returning empty array.');
      return [];
    }
    throw new Error(`Failed to fetch monthly deposit commitments: ${error.message}`);
  }
  
  // Filter out suspended/inactive members and commitments that are prior to the member's join date
  const filteredData = (data || []).filter((c: any) => {
    const rowStatus = (c.anggota?.status || 'aktif').toLowerCase();
    const memStatus = (c.anggota?.membership_status || 'ACTIVE').toUpperCase();
    if (rowStatus !== 'aktif' || memStatus !== 'ACTIVE') return false;

    if (!c.anggota?.created_at) return true; // If no created_at, assume valid
    
    const joinDate = new Date(c.anggota.created_at);
    const joinMonth = joinDate.getMonth() + 1; // 1-12
    const joinYear = joinDate.getFullYear();
    
    const commitMonth = c.for_month;
    const commitYear = c.for_year;
    
    // If commitment year is before join year, exclude
    if (commitYear < joinYear) return false;
    // If commitment year is same as join year, but month is before join month, exclude
    if (commitYear === joinYear && commitMonth < joinMonth) return false;
    
    return true;
  });
  
  try {
    const resolver = await loadSavingsRateConfig(true);
    const fallbackToday = new Date();

    // Cek transaksi pelunasan dari Buku Besar Matriks untuk mencegah penagihan ulang saat tarif berubah
    const matrixSettledKeys = new Set<string>();
    try {
      const hasAnyPaid = filteredData.some(
        (r: any) => Number(r.total_paid ?? r.paid_amount ?? 0) > 0
      );
      if (hasAnyPaid) {
        let txQuery: any = supabase
          .from('deposit_transactions')
          .select('for_year, for_month, description, transaction_type, member_deposits!inner(member_id, deposit_type_id)');
        if (txQuery && typeof txQuery.eq === 'function') {
          txQuery = txQuery.eq('transaction_type', 'deposit');
          if (month) txQuery = txQuery.eq('for_month', month);
          if (year) txQuery = txQuery.eq('for_year', year);
          const txRes = await txQuery;
          if (txRes && !txRes.error && Array.isArray(txRes.data)) {
            for (const tx of txRes.data) {
              const desc = String(tx.description || '').toLowerCase();
              if (
                desc.includes('buku besar') ||
                desc.includes('setoran rutin') ||
                desc.includes('matriks')
              ) {
                const md = Array.isArray(tx.member_deposits) ? tx.member_deposits[0] : tx.member_deposits;
                const mId = md?.member_id;
                const dtId = md?.deposit_type_id;
                const y = Number(tx.for_year || 0);
                const m = Number(tx.for_month || 0);
                if (mId && dtId && y > 0 && m > 0) {
                  matrixSettledKeys.add(`${mId}_${dtId}_${y}_${m}`);
                }
              }
            }
          }
        }
      }
    } catch {
      // Abaikan jika tabel/mock tidak mendukung query tambahan
    }

    return filteredData.map((row: any) => {
      const targetYear = Number(row.for_year ?? year ?? fallbackToday.getFullYear());
      const targetMonth = Number(row.for_month ?? month ?? fallbackToday.getMonth() + 1);
      const matchedType = resolver.depositTypes.find(
        (dt) =>
          (row.deposit_type_id && dt.id === row.deposit_type_id) ||
          (row.deposit_type_code &&
            dt.code &&
            normalizeDepositTypeCode(dt.code) === normalizeDepositTypeCode(row.deposit_type_code)) ||
          (row.deposit_name &&
            dt.name &&
            dt.name.toLowerCase() === String(row.deposit_name).toLowerCase())
      );
      const lookupCode = normalizeDepositTypeCode(
        matchedType?.code ||
          row.deposit_type_code ||
          matchedType?.name ||
          row.deposit_name ||
          ''
      );
      if (!lookupCode || !targetYear || !targetMonth) {
        return row;
      }
      const dynamicRate = resolver.resolveMemberRate(
        row.member_id,
        lookupCode,
        targetYear,
        targetMonth
      );
      if (!dynamicRate || dynamicRate <= 0) {
        return row;
      }
      const totalPaid = Number(row.total_paid ?? row.paid_amount ?? 0);
      const dtIdForKey = row.deposit_type_id || matchedType?.id || '';
      const isMatrixSettled =
        totalPaid > 0 &&
        Boolean(dtIdForKey) &&
        matrixSettledKeys.has(`${row.member_id}_${dtIdForKey}_${targetYear}_${targetMonth}`);
      const remaining = isMatrixSettled ? 0 : Math.max(0, dynamicRate - totalPaid);
      const existingStatus = String(row.status || '');
      const usesCapitalized =
        existingStatus === 'Lunas' || existingStatus === 'Belum Lunas';
      const nextStatus =
        remaining <= 0
          ? usesCapitalized
            ? 'Lunas'
            : 'lunas'
          : usesCapitalized
          ? 'Belum Lunas'
          : 'belum_lunas';
      return {
        ...row,
        commitment_amount: dynamicRate,
        remaining_balance: remaining,
        status: nextStatus,
      };
    }) as MonthlyDepositCommitment[];
  } catch (err) {
    console.warn('Gagal menyinkronkan komitmen simpanan dengan resolver tarif:', err);
    return filteredData as MonthlyDepositCommitment[];
  }
}
