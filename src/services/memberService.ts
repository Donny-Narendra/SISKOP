import { apiFetch } from '../lib/apiClient';
import {
  loadSyncedMasterData,
  invalidateMasterCache,
  patchCachedMasterData,
  type SyncMetadata,
  type SyncVersionsResponse,
} from '../utils/masterSyncCache';
import { markDataOrigin } from '../utils/dataOrigin';
import { hydrateLoanEngineStateFromRow } from '../shared/engines/loanScheduleEngine';
import { getActiveSavingsRateTiers } from './savingsRateService';
import { normalizeName, type InitialSavingsRow } from '../utils/initialSavingsParser';
import { normalizeSatker } from '../utils/memberMigrationParser';
import {
  syncOpeningSavingsBalanceToCashFlow,
  syncInitialSavingsOpeningCashFlow,
} from './cashFlowService';
import {
  parseBirthDateInput,
  formatTanggalLahir,
  formatTanggalLahirLong,
  hitungUsia,
  formatTanggalLahirWithAge,
  formatBirthDate,
  calculateAge,
} from '../utils/dateUtils';

export type { InitialSavingsRow };
export {
  syncOpeningSavingsBalanceToCashFlow,
  syncInitialSavingsOpeningCashFlow,
  parseBirthDateInput,
  formatTanggalLahir,
  formatTanggalLahirLong,
  hitungUsia,
  formatTanggalLahirWithAge,
  formatBirthDate,
  calculateAge,
  normalizeSatker,
};

export interface Anggota {
  id: string;
  nomor_referensi?: string | null;
  nrp: string;
  nama: string;
  satker?: string | null;
  tanggal_lahir?: string | null;
  tgl_awal_anggota?: string | null;
  status?: string;
  membership_status?: 'ACTIVE' | 'SUSPENDED' | 'PENDING_RESIGNED' | 'READY_TO_RESIGN' | 'RESIGNED_DEBT' | 'RESIGNED' | 'BLOCKED';
  suspended_at?: string | null;
  suspension_reason?: string | null;
  master_thp?: number;
  take_home_pay?: number;
  thp?: number;
  angsuran_lain_lain?: number;
  bank_account_number?: string | null;
  bank_name?: string | null;
  created_at?: string;
}

export interface AnggotaWithSimpanan extends Anggota {
  simpanan_pokok: number;
  simpanan_wajib: number;
  total_saldo: number;
}

export interface ImportMembersChunkedResult {
  totalProcessed: number;
  successCount: number;
  failedCount: number;
  errors: string[];
}

export interface MemberImportInput {
  nomor_referensi?: string | null;
  nrp: string;
  nama: string;
  satker?: string | null;
  tanggal_lahir?: string | null;
  bank_account_number?: string | null;
  status?: string;
  membership_status?: string;
  master_thp?: number;
  tgl_awal_anggota?: string | null;
  created_at?: string | null;
  jumlah_simpanan_pokok?: number;
  jumlah_simpanan_wajib?: number;
  jumlah_simpanan_belanja?: number;
  jumlah_simpanan_lebaran?: number;
  [key: string]: any;
}

export interface CreateMemberInput {
  nomor_referensi?: string | null;
  nrp: string;
  nama: string;
  satker?: string | null;
  tanggal_lahir?: string | null;
  master_thp?: number;
  take_home_pay?: number;
  bank_account_number?: string;
  tgl_awal_anggota?: string;
  status?: string;
  membership_status?: 'ACTIVE' | 'SUSPENDED' | 'PENDING_RESIGNED' | 'READY_TO_RESIGN' | 'RESIGNED_DEBT' | 'RESIGNED' | 'BLOCKED';
  suspended_at?: string | null;
  suspension_reason?: string | null;
}

export async function createMember(input: CreateMemberInput): Promise<Anggota> {
  let createdAt: string;
  if (input.tgl_awal_anggota && input.tgl_awal_anggota.trim()) {
    const d = new Date(input.tgl_awal_anggota);
    createdAt = !isNaN(d.getTime()) ? d.toISOString() : new Date().toISOString();
  } else {
    createdAt = new Date().toISOString();
  }

  const resolvedMembershipStatus = input.membership_status || 'ACTIVE';
  const resolvedStatus = input.status || (resolvedMembershipStatus === 'ACTIVE' ? 'aktif' : 'nonaktif');

  const anggotaPayload: Record<string, any> = {
    nomor_referensi: input.nomor_referensi?.trim() || null,
    nrp: input.nrp.trim(),
    nama: input.nama.trim(),
    tanggal_lahir: parseBirthDateInput(input.tanggal_lahir),
    master_thp: Number(input.master_thp) || 0,
    bank_account_number: input.bank_account_number?.trim() || null,
    status: resolvedStatus,
    membership_status: resolvedMembershipStatus,
    created_at: createdAt,
  };

  if (input.satker !== undefined) {
    anggotaPayload.satker = normalizeSatker(input.satker);
  }

  if (input.take_home_pay !== undefined) {
    anggotaPayload.take_home_pay = Number(input.take_home_pay) || 0;
  }

  if (resolvedMembershipStatus === 'SUSPENDED' || input.suspended_at !== undefined) {
    anggotaPayload.suspended_at = input.suspended_at ?? new Date().toISOString();
  }
  if (resolvedMembershipStatus === 'SUSPENDED' || input.suspension_reason !== undefined) {
    anggotaPayload.suspension_reason = input.suspension_reason ?? null;
  }

  const res = await apiFetch<{ success?: boolean; member: Anggota; sync_version?: number }>(
    '/api/members',
    {
      method: 'POST',
      body: JSON.stringify(anggotaPayload),
    }
  );

  if (res.member) {
    const liveMember = markDataOrigin({ ...res.member }, 'D1_LIVE');
    const patched = await patchCachedMasterData<Anggota[]>(
      'anggota',
      (current) =>
        [...current.filter((m) => m.id !== liveMember.id), liveMember].sort((a, b) =>
          (a.nama || '').localeCompare(b.nama || '', 'id')
        ),
      res.sync_version
    );
    if (!patched) {
      await invalidateMasterCache('anggota');
    }
    return liveMember;
  }

  await invalidateMasterCache('anggota');
  return res.member;
}

export async function getAnggotaWithSimpanan(): Promise<AnggotaWithSimpanan[]> {
  const [membersRes, depositsRes] = await Promise.all([
    apiFetch<{ members?: Anggota[] }>('/api/members', { method: 'GET' }),
    apiFetch<{ accounts?: Array<{ member_id: string; balance?: number; deposit_types?: { code?: string; name?: string } }> }>(
      '/api/deposits?view=accounts',
      { method: 'GET' }
    ).catch(() => ({ accounts: [] })),
  ]);

  const anggotaData = membersRes.members ?? [];
  const accounts = depositsRes.accounts ?? [];

  return anggotaData.map((a) => {
    const memberAccounts = accounts.filter((acc) => acc.member_id === a.id);
    const pokok = memberAccounts
      .filter((acc) => {
        const code = String(acc.deposit_types?.code || '').toUpperCase();
        const name = String(acc.deposit_types?.name || '').toLowerCase();
        return code === 'POKOK' || code === 'SP' || name.includes('pokok');
      })
      .reduce((sum, acc) => sum + Number(acc.balance ?? 0), 0);
    const wajib = memberAccounts
      .filter((acc) => {
        const code = String(acc.deposit_types?.code || '').toUpperCase();
        const name = String(acc.deposit_types?.name || '').toLowerCase();
        return code === 'WAJIB' || code === 'SW' || name.includes('wajib');
      })
      .reduce((sum, acc) => sum + Number(acc.balance ?? 0), 0);
    const totalSaldo = memberAccounts.reduce((sum, acc) => sum + Number(acc.balance ?? 0), 0);
    return {
      ...a,
      simpanan_pokok: pokok,
      simpanan_wajib: wajib,
      total_saldo: totalSaldo || pokok + wajib,
    };
  });
}

// --- Anggota CRUD ---

export interface MasterFetchOptions {
  forceRefresh?: boolean;
  prefetchedVersions?: SyncVersionsResponse | null;
  onSyncMeta?: (meta: SyncMetadata) => void;
}

/**
 * Memuat seluruh anggota koperasi dari Cloudflare D1 `/api/members` tanpa batas 1.000 baris,
 * dengan sinkronisasi cache lokal IndexedDB berbasis dirty-flag `sync_versions`.
 */
export async function fetchAllAnggotaPaged(options?: MasterFetchOptions): Promise<Anggota[]> {
  const result = await loadSyncedMasterData<Anggota[]>({
    tableName: 'anggota',
    forceRefresh: options?.forceRefresh,
    prefetchedVersions: options?.prefetchedVersions,
    fetcher: async () => {
      const res = await apiFetch<{ members?: Anggota[] }>('/api/members', { method: 'GET' });
      return Array.isArray(res?.members) ? res.members : [];
    },
  });
  options?.onSyncMeta?.({
    version: result.version,
    source: result.source,
    syncedAt: result.syncedAt,
  });
  return result.data;
}

export const fetchAnggota = fetchAllAnggotaPaged;

export async function getAnggota(options?: MasterFetchOptions): Promise<Anggota[]> {
  return fetchAllAnggotaPaged(options);
}

const INACTIVE_SYNCED_MEMBER_STATUSES = new Set([
  'NONAKTIF',
  'INACTIVE',
  'RESIGNED',
  'RESIGNED_DEBT',
  'KELUAR',
  'SUSPENDED',
  'PENDING_RESIGNED',
  'READY_TO_RESIGN',
  'BERHENTI',
  'BLOCKED',
]);

/**
 * Memeriksa apakah anggota dari cache master `'anggota'` berstatus aktif untuk loket transaksi.
 */
export function isActiveSyncedMember(member: {
  status?: string | null;
  membership_status?: string | null;
}): boolean {
  if (!member) return false;
  const rawStatus = String(member.status ?? '').trim().toUpperCase();
  const rawMembership = String(member.membership_status ?? '').trim().toUpperCase();

  if (
    INACTIVE_SYNCED_MEMBER_STATUSES.has(rawStatus) ||
    INACTIVE_SYNCED_MEMBER_STATUSES.has(rawMembership)
  ) {
    return false;
  }

  if (rawMembership !== '' && rawMembership !== 'ACTIVE' && rawMembership !== 'AKTIF') {
    return false;
  }

  if (rawStatus !== '' && rawStatus !== 'AKTIF' && rawStatus !== 'ACTIVE') {
    return false;
  }

  return true;
}

/**
 * Mengambil seluruh daftar anggota dari cache `'anggota'` terpadu (`masterSyncCache.ts`).
 */
export async function getSyncedMembers(options?: MasterFetchOptions): Promise<Anggota[]> {
  return fetchAllAnggotaPaged(options);
}

/**
 * Mengambil daftar anggota aktif dari cache `'anggota'` terpadu dan memfilternya di memori browser
 * (0 query D1 tambahan, 0 entri cache duplikat).
 */
export async function getSyncedActiveMembers(options?: MasterFetchOptions): Promise<Anggota[]> {
  const members = await getSyncedMembers(options);
  return members.filter((member) => isActiveSyncedMember(member));
}

/**
 * Mengambil daftar anggota yang boleh dilayani di loket Setoran (`/admin/setoran`):
 * anggota ACTIVE ditambah eks-anggota berstatus RESIGNED_DEBT (khusus pelunasan SISA_KLIRING).
 */
export async function getSyncedSetoranEligibleMembers(options?: MasterFetchOptions): Promise<Anggota[]> {
  const members = await getSyncedMembers(options);
  return members.filter(
    (member) =>
      isActiveSyncedMember(member) ||
      String(member.membership_status || '').trim().toUpperCase() === 'RESIGNED_DEBT'
  );
}

export async function addAnggota(data: Omit<Anggota, 'id' | 'created_at'>): Promise<Anggota> {
  const insertPayload = 'satker' in data ? { ...data, satker: normalizeSatker(data.satker) } : data;
  const res = await apiFetch<{ success?: boolean; member: Anggota }>('/api/members', {
    method: 'POST',
    body: JSON.stringify(insertPayload),
  });
  await invalidateMasterCache('anggota');
  return res.member;
}

export async function updateAnggota(id: string, updates: Partial<Omit<Anggota, 'id' | 'created_at'>>): Promise<Anggota> {
  const payload: Partial<Omit<Anggota, 'id' | 'created_at'>> = { ...updates };

  if ('satker' in updates) {
    payload.satker = normalizeSatker(updates.satker);
  }

  if (updates.master_thp !== undefined && updates.take_home_pay === undefined) {
    payload.take_home_pay = Number(updates.master_thp) || 0;
  }

  if (updates.membership_status) {
    payload.status = updates.membership_status === 'ACTIVE' ? 'aktif' : 'nonaktif';
    if (updates.membership_status === 'SUSPENDED') {
      payload.suspended_at = updates.suspended_at ?? new Date().toISOString();
      payload.suspension_reason = updates.suspension_reason ?? null;
    } else if (updates.membership_status === 'ACTIVE') {
      payload.suspended_at = null;
      payload.suspension_reason = null;
    }
  }

  const res = await apiFetch<{ success?: boolean; member: Anggota; sync_version?: number }>(
    `/api/members/${encodeURIComponent(id)}`,
    {
      method: 'PUT',
      body: JSON.stringify(payload),
    }
  );

  if (res.member) {
    const liveMember = markDataOrigin({ ...res.member }, 'D1_LIVE');
    const patched = await patchCachedMasterData<Anggota[]>(
      'anggota',
      (current) => current.map((m) => (m.id === id ? liveMember : m)),
      res.sync_version
    );
    if (!patched) {
      await invalidateMasterCache('anggota');
    }
    return liveMember;
  }

  await invalidateMasterCache('anggota');
  return res.member;
}

export interface UpdateMemberSuspensionPayload {
  memberId: string;
  memberName: string;
  memberNrp: string;
  oldStatus: string;
  newStatus: 'ACTIVE' | 'SUSPENDED';
  reason: string;
  userId?: string;
}

export async function updateMemberSuspensionStatus(
  payload: UpdateMemberSuspensionPayload
): Promise<void> {
  const trimmedReason = (payload.reason || '').trim();
  if (!trimmedReason) {
    throw new Error('Alasan perubahan status keanggotaan wajib diisi.');
  }

  const isSuspending = payload.newStatus === 'SUSPENDED';
  const res = await apiFetch<{ success?: boolean; member?: Anggota; sync_version?: number }>(
    `/api/members/${encodeURIComponent(payload.memberId)}`,
    {
      method: 'PUT',
      body: JSON.stringify({
        membership_status: payload.newStatus,
        status: isSuspending ? 'nonaktif' : 'aktif',
        suspended_at: isSuspending ? new Date().toISOString() : null,
        suspension_reason: isSuspending ? trimmedReason : null,
      }),
    }
  );
  if (res?.member) {
    const liveMember = markDataOrigin({ ...res.member }, 'D1_LIVE');
    const patched = await patchCachedMasterData<Anggota[]>(
      'anggota',
      (current) => current.map((m) => (m.id === payload.memberId ? liveMember : m)),
      res.sync_version
    );
    if (!patched) {
      await invalidateMasterCache('anggota');
    }
    return;
  }
  await invalidateMasterCache('anggota');
}

export async function deleteAnggota(id: string): Promise<void> {
  const res = await apiFetch<{ success?: boolean; deletedId?: string; sync_version?: number }>(
    `/api/members/${encodeURIComponent(id)}`,
    {
      method: 'DELETE',
    }
  );
  const targetId = res?.deletedId || id;
  const patched = await patchCachedMasterData<Anggota[]>(
    'anggota',
    (current) => current.filter((m) => m.id !== targetId),
    res?.sync_version
  );
  if (!patched) {
    await invalidateMasterCache('anggota');
  }
}

// --- Mass Member Chunked Import & Auto-Provisioning Engine ---

/**
 * Engine impor anggota massal dengan deduplikasi NRP & chunking berurutan (250 baris per batch)
 * melalui Cloudflare D1 (`/api/members/batch` action `import_members` dan `/api/deposits/import` mode `matrix_overwrite`).
 */
export async function importMembersChunked(
  parsedMemberList: MemberImportInput[],
  onProgress?: (currentCount: number, totalCount: number) => void
): Promise<ImportMembersChunkedResult> {
  const result: ImportMembersChunkedResult = {
    totalProcessed: 0,
    successCount: 0,
    failedCount: 0,
    errors: [],
  };

  if (!parsedMemberList || parsedMemberList.length === 0) {
    return result;
  }

  // Deduplikasi kunci unik NRP di browser (baris terakhir menang), baris tanpa NRP tetap diproses untuk pencatatan error
  const dedupedByNrp = new Map<string, MemberImportInput>();
  const invalidNrpRows: MemberImportInput[] = [];
  for (const m of parsedMemberList) {
    const cleanNrp = String(m?.nrp || '').trim();
    if (cleanNrp) {
      dedupedByNrp.set(cleanNrp, m);
    } else {
      invalidNrpRows.push(m);
    }
  }
  const effectiveList = [...dedupedByNrp.values(), ...invalidNrpRows];

  const CHUNK_SIZE = 250;
  const totalCount = effectiveList.length;

  let existingAccountsByNrp: Map<string, string[]> | null = null;
  const anyPositiveSavings = effectiveList.some(
    (m) =>
      (Number(m.jumlah_simpanan_wajib) || 0) > 0 ||
      (Number(m.jumlah_simpanan_belanja) || 0) > 0 ||
      (Number(m.jumlah_simpanan_lebaran) || 0) > 0 ||
      (Number(m.jumlah_simpanan_pokok) || 0) > 0
  );

  if (anyPositiveSavings) {
    try {
      const accRes = await apiFetch<{
        accounts?: Array<{ id?: string; anggota?: { nrp?: string } }>;
      }>('/api/deposits?view=accounts', { method: 'GET' });
      existingAccountsByNrp = new Map<string, string[]>();
      for (const acc of accRes?.accounts || []) {
        const nrp = acc?.anggota?.nrp ? String(acc.anggota.nrp).trim() : '';
        if (!nrp || !acc?.id) continue;
        const list = existingAccountsByNrp.get(nrp) || [];
        list.push(acc.id);
        existingAccountsByNrp.set(nrp, list);
      }
    } catch {
      existingAccountsByNrp = null;
    }
  }

  for (let i = 0; i < totalCount; i += CHUNK_SIZE) {
    const chunk = effectiveList.slice(i, i + CHUNK_SIZE);

    try {
      const chunkHasSatker = chunk.some((m) => normalizeSatker(m.satker) !== null);
      const memberPayloads = chunk
        .map((m) => {
          let createdAt = new Date().toISOString();
          if (m.tgl_awal_anggota && String(m.tgl_awal_anggota).trim()) {
            const d = new Date(m.tgl_awal_anggota);
            if (!isNaN(d.getTime())) createdAt = d.toISOString();
          } else if (m.created_at) {
            const d = new Date(m.created_at);
            if (!isNaN(d.getTime())) createdAt = d.toISOString();
          }

          const basePayload: Record<string, any> = {
            nomor_referensi: m.nomor_referensi ? String(m.nomor_referensi).trim() : null,
            nrp: String(m.nrp || '').trim(),
            nama: String(m.nama || '').trim(),
            tanggal_lahir: parseBirthDateInput(m.tanggal_lahir),
            bank_account_number: m.bank_account_number ? String(m.bank_account_number).trim() : null,
            status: m.status || 'aktif',
            membership_status: m.membership_status || 'ACTIVE',
            tgl_awal_anggota: m.tgl_awal_anggota ? String(m.tgl_awal_anggota).trim() : null,
            created_at: createdAt,
          };

          if (chunkHasSatker) {
            basePayload.satker = normalizeSatker(m.satker);
          }

          return basePayload;
        })
        .filter((m) => m.nrp && m.nama);

      if (memberPayloads.length === 0) {
        result.totalProcessed += chunk.length;
        result.failedCount += chunk.length;
        result.errors.push(
          `Batch ${Math.floor(i / CHUNK_SIZE) + 1}: Data anggota tidak memiliki NRP atau Nama yang valid.`
        );
        onProgress?.(result.totalProcessed, totalCount);
        continue;
      }

      const batchRes = await apiFetch<{
        success?: boolean;
        successCount?: number;
        failedCount?: number;
        errors?: string[];
      }>('/api/members/batch', {
        method: 'POST',
        body: JSON.stringify({
          action: 'import_members',
          members: memberPayloads,
        }),
      });

      const depositRows: Array<Record<string, any>> = [];
      const overwriteAccountIds: string[] = [];

      for (const m of chunk) {
        const nrpKey = String(m.nrp || '').trim();
        const namaKey = String(m.nama || '').trim();
        if (!nrpKey || !namaKey) continue;

        const jmlWajib = Number(m.jumlah_simpanan_wajib) || 0;
        const jmlBelanja = Number(m.jumlah_simpanan_belanja) || 0;
        const jmlLebaran = Number(m.jumlah_simpanan_lebaran) || 0;
        const jmlPokok = Number(m.jumlah_simpanan_pokok) || 0;
        const hasPositiveSavings =
          jmlWajib > 0 || jmlBelanja > 0 || jmlLebaran > 0 || jmlPokok > 0;

        if (!hasPositiveSavings) continue;

        if (existingAccountsByNrp) {
          const existingIds = existingAccountsByNrp.get(nrpKey) || [];
          overwriteAccountIds.push(...existingIds);
        }

        const dateStr = m.tgl_awal_anggota || m.created_at || new Date().toISOString();
        const validDate = new Date(dateStr);
        const safeDate = !isNaN(validDate.getTime()) ? validDate : new Date();
        const safeIso = safeDate.toISOString();
        const txDate = safeIso.slice(0, 10);

        const entries = [
          { code: 'SW', amount: jmlWajib },
          { code: 'SB', amount: jmlBelanja },
          { code: 'SL', amount: jmlLebaran },
          { code: 'SP', amount: jmlPokok },
        ];

        for (const entry of entries) {
          if (entry.amount <= 0) continue;
          depositRows.push({
            nrp: nrpKey,
            deposit_type_code: entry.code,
            amount: entry.amount,
            description: 'Saldo Awal Migrasi Sistem',
            for_month: null,
            for_year: null,
            period_month: null,
            period_year: null,
            payment_method: 'saldo_awal',
            transaction_date: txDate,
            created_at: safeIso,
          });
        }
      }

      if (depositRows.length > 0 || overwriteAccountIds.length > 0) {
        await apiFetch('/api/deposits/import', {
          method: 'POST',
          body: JSON.stringify({
            mode: 'matrix_overwrite',
            preserve_opening_cutoff: false,
            record_cash_flow: false,
            overwrite_account_ids: Array.from(new Set(overwriteAccountIds)),
            rows: depositRows,
          }),
        });
      }

      const skippedInChunk = chunk.length - memberPayloads.length;
      const batchSuccess =
        typeof batchRes?.successCount === 'number' ? batchRes.successCount : memberPayloads.length;
      const batchFailed = typeof batchRes?.failedCount === 'number' ? batchRes.failedCount : 0;

      result.totalProcessed += chunk.length;
      result.successCount += batchSuccess;
      result.failedCount += batchFailed + skippedInChunk;
      if (Array.isArray(batchRes?.errors) && batchRes.errors.length > 0) {
        result.errors.push(...batchRes.errors);
      }
    } catch (batchErr: any) {
      result.totalProcessed += chunk.length;
      result.failedCount += chunk.length;
      const errorMsg = `Batch ${Math.floor(i / CHUNK_SIZE) + 1} (${chunk.length} data): ${batchErr?.message || 'Gagal'}`;
      result.errors.push(errorMsg);
      console.error(errorMsg, batchErr);
    }

    onProgress?.(result.totalProcessed, totalCount);
  }

  if (dedupedByNrp.size > 0) {
    await invalidateMasterCache('anggota');
  }

  return result;
}

export const batchInsertMembers = importMembersChunked;
export const processBatchMemberMigration = importMembersChunked;
export const executeMemberMigration = importMembersFromExcel;

export async function importMembersFromExcel(
  fileOrBuffer: File | ArrayBuffer,
  onProgress?: (currentCount: number, totalCount: number) => void
): Promise<ImportMembersChunkedResult> {
  const { parseMemberExcel } = await import('../utils/memberExcelParser');
  const parseResult = await parseMemberExcel(fileOrBuffer);
  if (parseResult.errors.length > 0 && parseResult.rows.length === 0) {
    throw new Error(`Gagal mem-parsing file Excel: ${parseResult.errors.join(', ')}`);
  }
  return importMembersChunked(parseResult.rows, onProgress);
}

/**
 * Mengambil nilai acuan tarif simpanan aktif (Simpanan Pokok, Wajib, Belanja, Lebaran)
 * untuk digunakan pada pendaftaran anggota baru atau validasi default rekening simpanan.
 */
export async function getActiveMemberDepositDefaults(): Promise<{
  pokok: number;
  wajib: number;
  belanja: number;
  lebaran: number;
}> {
  let activeRates: Record<string, number> = {};
  try {
    activeRates = await getActiveSavingsRateTiers();
  } catch (e) {
    console.warn('Gagal memuat tarif bertingkat untuk default anggota:', e);
  }

  return {
    pokok: activeRates['POKOK'] || activeRates['SP'] || 100000,
    wajib: activeRates['WAJIB'] || activeRates['SW'] || 50000,
    belanja: activeRates['BELANJA'] || activeRates['SB'] || 25000,
    lebaran: activeRates['LEBARAN'] || activeRates['SL'] || 30000,
  };
}

/**
 * Sanitasi nilai numerik THP agar bersih dari karakter non-numerik (Rp, titik, spasi, desimal ,00).
 */
export function cleanThpNumber(val: any): number {
  if (typeof val === 'number') return isNaN(val) ? 0 : val;
  if (!val) return 0;
  let str = String(val).trim().replace(/[,.]00$/, '');
  const cleaned = str.replace(/[^0-9]/g, '');
  return Number(cleaned) || 0;
}

/**
 * Ekstraksi nilai THP numerik anggota dengan fallback berurutan dan pembersihan karakter non-numerik.
 * Mendukung variasi kolom: take_home_pay, master_thp, salary.
 */
export function extractMemberTHP(member: any): number {
  if (!member) return 0;
  // Cari kolom yang memiliki nominal > 0 terlebih dahulu
  const candidates = [
    member.master_thp,
    member.take_home_pay,
    member.thp,
    member.gaji_pokok,
    member.base_salary,
    member.salary,
  ];
  for (const c of candidates) {
    if (c !== undefined && c !== null && c !== '') {
      const num = cleanThpNumber(c);
      if (num > 0) return num;
    }
  }
  const rawThp =
    member.master_thp ??
    member.take_home_pay ??
    member.thp ??
    member.gaji_pokok ??
    member.base_salary ??
    member.salary ??
    0;
  return cleanThpNumber(rawThp);
}

/**
 * Mengambil daftar anggota aktif dengan kolom data gaji lengkap untuk keperluan pinjaman.
 */
export async function getActiveMembersForLoan() {
  const res = await apiFetch<{ members?: Anggota[] }>('/api/members?status=ACTIVE', {
    method: 'GET',
  });
  const data = Array.isArray(res?.members) ? res.members : [];

  return data.filter(
    (m: any) =>
      (!m.status || String(m.status).toLowerCase() === 'aktif') &&
      (!m.membership_status || String(m.membership_status).toUpperCase() === 'ACTIVE')
  );
}

export interface MemberComprehensiveExportRow {
  nomor_referensi?: string;
  nrp: string;
  nama: string;
  satker?: string;
  tanggal_lahir: string;
  bank_account_number: string;
  membership_status: string;
  tgl_awal_anggota: string;
  jumlah_simpanan_pokok: number;
  jumlah_simpanan_wajib: number;
  jumlah_simpanan_belanja: number;
  jumlah_simpanan_lebaran: number;
  jumlah_pinjaman: number;
  tgl_awal_pinjaman: string;
  tenor: number;
  sisa_pinjaman: number;
}

interface MembersExportApiPayload {
  members?: any[];
  depositTypes?: any[];
  memberDeposits?: any[];
  loanTypes?: any[];
  loans?: any[];
}

function formatSafeDate(dateInput?: string | Date | null): string {
  if (!dateInput) return '';
  if (typeof dateInput === 'string') {
    const trimmed = dateInput.trim();
    if (!trimmed) return '';
    // Format YYYY-MM-DD
    const match = trimmed.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
    if (match) {
      const y = parseInt(match[1], 10);
      const m = String(parseInt(match[2], 10)).padStart(2, '0');
      const d = String(parseInt(match[3], 10)).padStart(2, '0');
      return `${y}-${m}-${d}`;
    }
  }
  const d = new Date(dateInput);
  if (isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

const EXPORT_IN_CHUNK_SIZE = 100;

async function fetchMembersExportBundle(
  memberIds?: string[]
): Promise<MembersExportApiPayload> {
  const url =
    memberIds && memberIds.length > 0 && memberIds.length <= EXPORT_IN_CHUNK_SIZE
      ? `/api/reports/members-export?member_ids=${encodeURIComponent(memberIds.join(','))}`
      : '/api/reports/members-export';

  try {
    return (await apiFetch<MembersExportApiPayload>(url, { method: 'GET' })) || {};
  } catch (err: any) {
    const msg = err?.message || 'Gagal memuat dataset ekspor anggota';
    throw new Error(
      msg.startsWith('Gagal memuat data anggota')
        ? msg
        : `Gagal memuat data anggota: ${msg}`
    );
  }
}

function classifyDepositCategory(
  code?: string | null,
  name?: string | null
): 'pokok' | 'wajib' | 'belanja' | 'lebaran' | null {
  const c = (code || '').trim().toUpperCase();
  const n = (name || '').trim().toLowerCase();

  if (c === 'POKOK' || c === 'SP' || n.includes('pokok')) return 'pokok';
  if (c === 'WAJIB' || c === 'SW' || n.includes('wajib')) return 'wajib';
  if (c === 'BELANJA' || c === 'SB' || n.includes('belanja')) return 'belanja';
  if (c === 'LEBARAN' || c === 'SL' || n.includes('lebaran') || n.includes('hari raya')) {
    return 'lebaran';
  }
  return null;
}

function computeMemberDepositTotals(
  targetMemberSet: Set<string>,
  depositTypes: any[],
  memberDeposits: any[]
): Map<string, { pokok: number; wajib: number; belanja: number; lebaran: number }> {
  const depositTypeMap = new Map<string, { code?: string | null; name?: string | null }>();
  for (const dt of depositTypes) {
    if (dt?.id) {
      depositTypeMap.set(dt.id, { code: dt.code, name: dt.name });
    }
  }

  const depositTotals = new Map<
    string,
    { pokok: number; wajib: number; belanja: number; lebaran: number }
  >();

  for (const dep of memberDeposits) {
    const memberId = dep?.member_id;
    if (!memberId || !targetMemberSet.has(memberId)) continue;

    let totals = depositTotals.get(memberId);
    if (!totals) {
      totals = { pokok: 0, wajib: 0, belanja: 0, lebaran: 0 };
      depositTotals.set(memberId, totals);
    }

    const typeInfo = depositTypeMap.get(dep.deposit_type_id);
    const category = classifyDepositCategory(
      dep.deposit_type_code ?? typeInfo?.code,
      typeInfo?.name
    );
    if (!category) continue;

    totals[category] += Number(dep.balance || 0);
  }

  return depositTotals;
}

function resolveLoanExportBalances(loan: any): {
  principal: number;
  paidPrincipal: number;
  remainingPrincipal: number;
} {
  const principal = Math.max(0, Number(loan?.principal_amount ?? loan?.amount ?? 0) || 0);
  if (principal <= 0) {
    return { principal: 0, paidPrincipal: 0, remainingPrincipal: 0 };
  }

  try {
    const state = hydrateLoanEngineStateFromRow({
      id: String(loan.id || ''),
      member_id: String(loan.member_id || ''),
      principal_amount: principal,
      amount: loan.amount,
      agreed_tenor_months: loan.agreed_tenor_months,
      tenor: loan.tenor,
      first_due_period: loan.first_due_period,
      disbursed_at: loan.disbursed_at,
      start_date: loan.start_date,
      created_at: loan.created_at,
      status: loan.status,
      monthly_installment: loan.monthly_installment,
      last_installment_amount: loan.last_installment_amount,
      monthly_target: loan.monthly_target,
      paid_terms_count: loan.paid_terms_count,
      paid_principal: loan.paid_principal,
      remaining_principal: loan.remaining_principal,
      sisa_pinjaman: loan.sisa_pinjaman,
      payment_history_json: loan.payment_history_json,
      monthly_summary_json: loan.monthly_summary_json,
      yearly_summary_json: loan.yearly_summary_json,
    });
    return {
      principal: state.principal_amount,
      paidPrincipal: Math.max(0, state.paid_principal),
      remainingPrincipal: Math.max(0, state.remaining_principal),
    };
  } catch {
    const remaining = Math.max(
      0,
      Number(loan?.remaining_principal ?? loan?.sisa_pinjaman ?? principal) || 0
    );
    const paid =
      loan?.paid_principal !== undefined && loan?.paid_principal !== null
        ? Math.max(0, Number(loan.paid_principal) || 0)
        : Math.max(0, principal - remaining);
    return { principal, paidPrincipal: paid, remainingPrincipal: remaining };
  }
}

export async function getMembersComprehensiveReport(
  memberIds?: string[]
): Promise<MemberComprehensiveExportRow[]> {
  if (memberIds && memberIds.length === 0) {
    return [];
  }

  const bundle = await fetchMembersExportBundle(memberIds);
  const rawMembers = Array.isArray(bundle.members) ? bundle.members : [];
  const members =
    memberIds && memberIds.length > 0
      ? (() => {
          const idSet = new Set(memberIds);
          return rawMembers.filter((m: any) => idSet.has(m.id));
        })()
      : rawMembers;

  if (members.length === 0) {
    return [];
  }

  const targetMemberSet = new Set<string>(members.map((m: any) => m.id).filter(Boolean));
  const depositTypes = Array.isArray(bundle.depositTypes) ? bundle.depositTypes : [];
  const memberDeposits = Array.isArray(bundle.memberDeposits) ? bundle.memberDeposits : [];
  const loansData = Array.isArray(bundle.loans) ? bundle.loans : [];

  const depositTotals = computeMemberDepositTotals(
    targetMemberSet,
    depositTypes,
    memberDeposits
  );

  const activeLoans = loansData.filter(
    (loan: any) => loan?.member_id && targetMemberSet.has(loan.member_id)
  );

  const memberLoansMap = new Map<string, any[]>();
  for (const loan of activeLoans) {
    const list = memberLoansMap.get(loan.member_id) || [];
    list.push(loan);
    memberLoansMap.set(loan.member_id, list);
  }

  const result: MemberComprehensiveExportRow[] = members.map((m: any) => {
    const dep = depositTotals.get(m.id) || { pokok: 0, wajib: 0, belanja: 0, lebaran: 0 };
    const memberLoans = memberLoansMap.get(m.id) || [];

    let jumlahPinjaman = 0;
    let sisaPinjaman = 0;
    let tenor = 0;
    let tglAwalPinjaman = '';

    for (const loan of memberLoans) {
      const { principal, remainingPrincipal } = resolveLoanExportBalances(loan);
      jumlahPinjaman += principal;
      sisaPinjaman += remainingPrincipal;

      const loanTenor = Number(loan.agreed_tenor_months || loan.tenor || 0);
      if (loanTenor > tenor) {
        tenor = loanTenor;
      }

      const dateStr =
        loan.disbursed_at || loan.start_date || loan.approved_at || loan.created_at || loan.applied_at;
      if (dateStr) {
        const formatted = formatSafeDate(dateStr);
        if (!tglAwalPinjaman || (formatted && formatted < tglAwalPinjaman)) {
          tglAwalPinjaman = formatted;
        }
      }
    }

    return {
      nomor_referensi: m.nomor_referensi || '',
      nrp: m.nrp || '',
      nama: m.nama || '',
      satker: String(m.satker ?? ''),
      tanggal_lahir: formatSafeDate(m.tanggal_lahir),
      bank_account_number: m.bank_account_number || '',
      membership_status: m.membership_status || m.status || 'ACTIVE',
      tgl_awal_anggota: formatSafeDate(m.tgl_awal_anggota || m.joined_at || m.created_at),
      jumlah_simpanan_pokok: Math.max(0, dep.pokok),
      jumlah_simpanan_wajib: Math.max(0, dep.wajib),
      jumlah_simpanan_belanja: Math.max(0, dep.belanja),
      jumlah_simpanan_lebaran: Math.max(0, dep.lebaran),
      jumlah_pinjaman: Math.max(0, jumlahPinjaman),
      tgl_awal_pinjaman: tglAwalPinjaman,
      tenor: Math.max(0, tenor),
      sisa_pinjaman: Math.max(0, sisaPinjaman),
    };
  });

  return result;
}

export interface MemberTemplateDataAnggotaRow {
  id?: string;
  nomor_referensi: string;
  nrp: string;
  nama: string;
  satker?: string;
  tanggal_lahir: string;
  bank_account_number: string;
  membership_status: string;
  tgl_awal_anggota: string;
  komitmen_tarif_lebaran?: number;
  keterangan_tarif_lebaran?: string;
}

export interface MemberTemplateDataAkhirSimpananRow {
  nomor_referensi: string;
  nrp: string;
  nama: string;
  jumlah_simpanan_pokok: number;
  jumlah_simpanan_wajib: number;
  jumlah_simpanan_belanja: number;
  jumlah_simpanan_lebaran: number;
}

export interface MemberTemplateDataAkhirPinjamanRow {
  nomor_referensi: string;
  nrp: string;
  nama: string;
  jenis_pinjaman: string;
  jumlah_pinjaman: number;
  tgl_awal_pinjaman: string;
  nilai_angsuran: number;
  tenor: number;
  total_terangsur: number;
}

export interface MemberTemplateExportBundle {
  anggota: MemberTemplateDataAnggotaRow[];
  simpanan: MemberTemplateDataAkhirSimpananRow[];
  pinjaman: MemberTemplateDataAkhirPinjamanRow[];
  members?: any[];
}

export async function getMembersTemplateExportData(
  memberIds?: string[]
): Promise<MemberTemplateExportBundle> {
  if (memberIds && memberIds.length === 0) {
    return { anggota: [], simpanan: [], pinjaman: [], members: [] };
  }

  const bundle = await fetchMembersExportBundle(memberIds);
  const rawMembers = Array.isArray(bundle.members) ? bundle.members : [];
  const members =
    memberIds && memberIds.length > 0
      ? (() => {
          const idSet = new Set(memberIds);
          return rawMembers.filter((m: any) => idSet.has(m.id));
        })()
      : rawMembers;

  if (members.length === 0) {
    return { anggota: [], simpanan: [], pinjaman: [] };
  }

  const targetMemberSet = new Set<string>(members.map((m: any) => m.id).filter(Boolean));
  const depositTypes = Array.isArray(bundle.depositTypes) ? bundle.depositTypes : [];
  const memberDeposits = Array.isArray(bundle.memberDeposits) ? bundle.memberDeposits : [];
  const loanTypesData = Array.isArray(bundle.loanTypes) ? bundle.loanTypes : [];
  const loansData = Array.isArray(bundle.loans) ? bundle.loans : [];

  const depositTotals = computeMemberDepositTotals(
    targetMemberSet,
    depositTypes,
    memberDeposits
  );

  const loanTypeMap = new Map<string, { code?: string | null; name?: string | null }>();
  for (const lt of loanTypesData) {
    if (lt?.id) {
      loanTypeMap.set(lt.id, { code: lt.code, name: lt.name });
    }
  }

  const activeLoans = loansData.filter(
    (loan: any) => loan?.member_id && targetMemberSet.has(loan.member_id)
  );

  const memberLoansMap = new Map<string, any[]>();
  for (const loan of activeLoans) {
    const list = memberLoansMap.get(loan.member_id) || [];
    list.push(loan);
    memberLoansMap.set(loan.member_id, list);
  }

  const anggotaRows: MemberTemplateDataAnggotaRow[] = [];
  const simpananRows: MemberTemplateDataAkhirSimpananRow[] = [];
  const pinjamanRows: MemberTemplateDataAkhirPinjamanRow[] = [];

  for (const m of members) {
    const nomorReferensi = String(m.nomor_referensi ?? '');
    const nrp = String(m.nrp ?? '');
    const nama = String(m.nama ?? '');

    anggotaRows.push({
      id: m.id,
      nomor_referensi: nomorReferensi,
      nrp,
      nama,
      satker: String(m.satker ?? ''),
      tanggal_lahir: formatSafeDate(m.tanggal_lahir || m.birth_date),
      bank_account_number: String(m.bank_account_number ?? ''),
      membership_status: String(m.membership_status || m.status || 'ACTIVE'),
      tgl_awal_anggota: formatSafeDate(m.tgl_awal_anggota || m.joined_at || m.created_at),
    });

    const dep = depositTotals.get(m.id) || { pokok: 0, wajib: 0, belanja: 0, lebaran: 0 };
    simpananRows.push({
      nomor_referensi: nomorReferensi,
      nrp,
      nama,
      jumlah_simpanan_pokok: Math.max(0, dep.pokok),
      jumlah_simpanan_wajib: Math.max(0, dep.wajib),
      jumlah_simpanan_belanja: Math.max(0, dep.belanja),
      jumlah_simpanan_lebaran: Math.max(0, dep.lebaran),
    });

    const memberLoans = memberLoansMap.get(m.id) || [];
    if (memberLoans.length === 0) {
      pinjamanRows.push({
        nomor_referensi: nomorReferensi,
        nrp,
        nama,
        jenis_pinjaman: '-',
        jumlah_pinjaman: 0,
        tgl_awal_pinjaman: '',
        nilai_angsuran: 0,
        tenor: 0,
        total_terangsur: 0,
      });
    } else {
      for (const loan of memberLoans) {
        const loanType = loanTypeMap.get(loan.loan_type_id);
        const { paidPrincipal } = resolveLoanExportBalances(loan);

        pinjamanRows.push({
          nomor_referensi: nomorReferensi,
          nrp,
          nama,
          jenis_pinjaman: loanType?.name || loanType?.code || '-',
          jumlah_pinjaman: Number(loan.principal_amount ?? loan.amount ?? 0),
          tgl_awal_pinjaman: formatSafeDate(
            loan.disbursed_at || loan.start_date || loan.approved_at || loan.created_at
          ),
          nilai_angsuran: Number(
            loan.monthly_installment ?? loan.planned_installment_amount ?? loan.monthly_target ?? 0
          ),
          tenor: Number(loan.agreed_tenor_months ?? loan.tenor ?? 0),
          total_terangsur: Math.max(0, paidPrincipal),
        });
      }
    }
  }

  return {
    anggota: anggotaRows,
    simpanan: simpananRows,
    pinjaman: pinjamanRows,
    members,
  };
}

export const RESET_MEMBERS_CONFIRMATION_PHRASE = 'RESET ANGGOTA' as const;

export interface ResetMembersResult {
  success: boolean;
  members_deleted?: number;
  cash_flow_deleted?: number;
  loans_deleted?: number;
  deposits_deleted?: number;
  message?: string;
}

/**
 * Mengosongkan seluruh data anggota dan mutasi terkait secara permanen melalui
 * endpoint D1 atomik `POST /api/system/reset` (`action: 'reset_all_members'`).
 */
export async function resetAllMembersData(
  confirmationPhrase: string = RESET_MEMBERS_CONFIRMATION_PHRASE
): Promise<ResetMembersResult> {
  const trimmedPhrase = (confirmationPhrase ?? '').trim();
  if (trimmedPhrase !== RESET_MEMBERS_CONFIRMATION_PHRASE) {
    throw new Error(`Konfirmasi tidak valid. Ketik tepat: ${RESET_MEMBERS_CONFIRMATION_PHRASE}`);
  }

  const data = await apiFetch<Record<string, any>>('/api/system/reset', {
    method: 'POST',
    body: JSON.stringify({
      action: 'reset_all_members',
      confirmation_phrase: trimmedPhrase,
    }),
  });

  await invalidateMasterCache('anggota');

  await syncOpeningSavingsBalanceToCashFlow().catch((cfErr) => {
    console.warn('Gagal menyinkronkan cash_flow setelah reset anggota:', cfErr);
  });

  const payload = data && typeof data === 'object' ? data : {};
  return {
    success: payload.success ?? true,
    members_deleted: typeof payload.members_deleted === 'number' ? payload.members_deleted : 0,
    cash_flow_deleted: typeof payload.cash_flow_deleted === 'number' ? payload.cash_flow_deleted : 0,
    message:
      payload.message || 'Seluruh data anggota dan mutasi terkait berhasil dikosongkan.',
  };
}

export {
  syncInitialLoanBalances,
  type InitialLoansSyncResult,
} from './loanService';

export interface InitialSavingsSyncResult {
  updatedCount: number;
  skippedNrps: string[];
  effectiveDate: string;
}

/**
 * Menyimpan saldo awal simpanan anggota (Pokok, Wajib, Belanja, Lebaran) berdasarkan NRP
 * melalui Cloudflare D1 `POST /api/deposits/import` (`mode: 'opening_balance_sync'`)
 * dengan prinsip Clean Overwrite dan sinkronisasi arus kas cut-off.
 */
export async function syncInitialSavingsBalances(
  rows: InitialSavingsRow[],
  effectiveDate: string,
  onProgress?: (current: number, total: number, currentMemberName?: string) => void
): Promise<InitialSavingsSyncResult> {
  const trimmedDate = typeof effectiveDate === 'string' ? effectiveDate.trim() : '';
  if (!trimmedDate || !/^\d{4}-\d{2}-\d{2}$/.test(trimmedDate)) {
    throw new Error('Tanggal aktif saldo awal wajib diisi dengan format YYYY-MM-DD yang valid.');
  }

  const [yStr, mStr, dStr] = trimmedDate.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  const parsedEffectiveDate = new Date(Date.UTC(y, m - 1, d));
  if (
    isNaN(parsedEffectiveDate.getTime()) ||
    parsedEffectiveDate.getUTCFullYear() !== y ||
    parsedEffectiveDate.getUTCMonth() !== m - 1 ||
    parsedEffectiveDate.getUTCDate() !== d
  ) {
    throw new Error('Tanggal aktif saldo awal wajib diisi dengan format YYYY-MM-DD yang valid.');
  }

  if (!rows || rows.length === 0) {
    throw new Error('Tidak ada data baris saldo awal untuk disimpan.');
  }

  const membersRes = await apiFetch<{
    members?: Array<{ id: string; nrp: string; nama?: string }>;
  }>('/api/members', { method: 'GET' });
  const memberRows = Array.isArray(membersRes?.members) ? membersRes.members : [];

  const memberMap = new Map<string, { id: string; nama?: string }>();
  for (const mem of memberRows) {
    if (mem.nrp) {
      memberMap.set(String(mem.nrp).trim(), { id: mem.id, nama: mem.nama });
    }
  }

  let totalImportedOpening = 0;
  for (const row of rows) {
    if (row.isValid === false) {
      throw new Error(row.errorMessage || `Data saldo awal untuk NRP ${row.nrp} tidak valid.`);
    }

    const rowTotal =
      Math.max(0, Math.round(Number(row.jumlah_simpanan_pokok) || 0)) +
      Math.max(0, Math.round(Number(row.jumlah_simpanan_wajib) || 0)) +
      Math.max(0, Math.round(Number(row.jumlah_simpanan_belanja) || 0)) +
      Math.max(0, Math.round(Number(row.jumlah_simpanan_lebaran) || 0));
    totalImportedOpening += rowTotal;

    if (rowTotal > 0) {
      const nrpKey = String(row.nrp || '').trim();
      const dbMember = memberMap.get(nrpKey);
      if (!dbMember) {
        throw new Error(
          `NRP ${nrpKey} (${row.nama || '-'}) belum terdaftar di sistem. Silakan isi/impor data anggotanya terlebih dahulu!`
        );
      }
      if (
        dbMember.nama &&
        String(dbMember.nama).trim() !== '' &&
        normalizeName(row.nama) !== normalizeName(dbMember.nama)
      ) {
        throw new Error(
          `Nama tidak cocok! Di Excel tertulis '${row.nama || '-'}', sedangkan di sistem untuk NRP ${nrpKey} terdaftar atas nama '${dbMember.nama}'.`
        );
      }
    }
  }

  // Deduplicate validated rows by NRP (last-row wins) before sequential chunked upload
  const dedupedOpening = new Map<string, InitialSavingsRow>();
  const nonNrpOpening: InitialSavingsRow[] = [];
  for (const row of rows) {
    const nrpKey = String(row.nrp || '').trim();
    if (nrpKey) {
      dedupedOpening.set(nrpKey, row);
    } else {
      nonNrpOpening.push(row);
    }
  }
  const uniqueRows = [...dedupedOpening.values(), ...nonNrpOpening];

  const CHUNK_SIZE = 250;
  let totalUpdatedCount = 0;
  const allSkippedNrps: string[] = [];
  let accumulatedTotalAmount = 0;
  let hasServerTotalAmount = false;
  let resolvedEffectiveDate = trimmedDate;

  for (let i = 0; i < uniqueRows.length; i += CHUNK_SIZE) {
    const chunk = uniqueRows.slice(i, i + CHUNK_SIZE);
    const importRes = await apiFetch<{
      success?: boolean;
      updatedCount?: number;
      skippedNrps?: string[];
      effectiveDate?: string;
      totalAmount?: number;
    }>('/api/deposits/import', {
      method: 'POST',
      body: JSON.stringify({
        mode: 'opening_balance_sync',
        effective_date: trimmedDate,
        rows: chunk,
      }),
    });

    totalUpdatedCount += Number(importRes?.updatedCount ?? 0);
    if (Array.isArray(importRes?.skippedNrps) && importRes.skippedNrps.length > 0) {
      allSkippedNrps.push(...importRes.skippedNrps);
    }
    if (importRes?.effectiveDate) {
      resolvedEffectiveDate = importRes.effectiveDate;
    }
    if (typeof importRes?.totalAmount === 'number' && !isNaN(importRes.totalAmount)) {
      accumulatedTotalAmount += importRes.totalAmount;
      hasServerTotalAmount = true;
    }

    if (onProgress) {
      for (let j = 0; j < chunk.length; j++) {
        onProgress(i + j + 1, uniqueRows.length, chunk[j]?.nama);
      }
    }
  }

  const finalTotalOpening = hasServerTotalAmount
    ? accumulatedTotalAmount
    : totalImportedOpening;

  await syncOpeningSavingsBalanceToCashFlow(trimmedDate, finalTotalOpening).catch((cfErr) => {
    console.warn('Gagal menyinkronkan saldo awal simpanan ke cash_flow:', cfErr);
  });

  return {
    updatedCount: totalUpdatedCount,
    skippedNrps: allSkippedNrps,
    effectiveDate: resolvedEffectiveDate,
  };
}
