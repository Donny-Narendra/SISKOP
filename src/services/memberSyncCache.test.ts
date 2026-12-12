import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../lib/apiClient', async () => {
  const actual = await vi.importActual<typeof import('../lib/apiClient')>('../lib/apiClient');
  return {
    ...actual,
    apiFetch: vi.fn(),
  };
});

import { apiFetch } from '../lib/apiClient';
import {
  clearAllMasterSyncCache,
  loadSyncedMasterData,
  type SyncMetadata,
} from '../utils/masterSyncCache';
import {
  addAnggota,
  createMember,
  deleteAnggota,
  fetchAllAnggotaPaged,
  fetchAnggota,
  getAnggota,
  importMembersChunked,
  RESET_MEMBERS_CONFIRMATION_PHRASE,
  resetAllMembersData,
  updateAnggota,
  updateMemberSuspensionStatus,
  type Anggota,
} from './memberService';
import { executeMigration, type MigrationRowData } from './memberExcelService';
import { settlementService } from './settlementService';
import {
  executeSystemTransactionalReset,
  RESET_CONFIRMATION_PHRASE,
} from './systemResetService';
import {
  applySalaryReconciliation,
  confirmSalaryReconciliation,
} from './salaryImportService';

const mockedApiFetch = vi.mocked(apiFetch);

function makeVersionsResponse(versions: Record<string, number>): Response {
  const updatedAt: Record<string, string> = {};
  for (const key of Object.keys(versions)) {
    updatedAt[key] = '2026-12-12T02:00:00.000Z';
  }
  return new Response(JSON.stringify({ versions, updatedAt }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeMigrationRow(overrides: Partial<MigrationRowData> = {}): MigrationRowData {
  return {
    nomor_referensi: '0001',
    nrp: '123456',
    nama: 'Serma Uji',
    satker: 'PITU',
    tanggal_lahir: '1988-01-01',
    bank_account_number: '11223344',
    membership_status: 'ACTIVE',
    tgl_awal_anggota: '2024-01-01',
    jumlah_simpanan_pokok: 0,
    jumlah_simpanan_wajib: 0,
    jumlah_simpanan_belanja: 0,
    jumlah_simpanan_lebaran: 0,
    jumlah_pinjaman: 0,
    tgl_awal_pinjaman: null,
    tenor: 0,
    sisa_pinjaman: 0,
    n_bulan_simpanan: 1,
    wajib_per_bulan: 0,
    belanja_per_bulan: 0,
    lebaran_per_bulan: 0,
    n_bulan_pinjaman: 1,
    sudah_diangsur: 0,
    angsuran_lampau_per_bulan: 0,
    ...overrides,
  };
}

describe('memberSyncCache - anggota sync cache & service invalidations', () => {
  let serverVersions: Record<string, number>;
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    mockedApiFetch.mockReset();
    await clearAllMasterSyncCache();

    serverVersions = {
      anggota: 1,
      deposit_types: 1,
      loan_types: 1,
    };

    fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/sync/versions')) {
        return makeVersionsResponse(serverVersions);
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchSpy);
  });

  afterEach(async () => {
    await clearAllMasterSyncCache();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe('fetchAllAnggotaPaged & getAnggota caching', () => {
    it('serves cold network fetch on v1, warm cache hit with 0 /api/members calls, re-fetches on v2, and respects forceRefresh', async () => {
      const v1Members: Anggota[] = [
        { id: 'm-1', nrp: '1001', nama: 'Kopda Satu' },
        { id: 'm-2', nrp: '1002', nama: 'Sertu Dua' },
      ];
      const v2Members: Anggota[] = [
        ...v1Members,
        { id: 'm-3', nrp: '1003', nama: 'Serka Tiga' },
      ];
      const v2ForcedMembers: Anggota[] = [
        { id: 'm-1', nrp: '1001', nama: 'Kopda Satu Fresh' },
      ];

      mockedApiFetch
        .mockResolvedValueOnce({ members: v1Members })
        .mockResolvedValueOnce({ members: v2Members })
        .mockResolvedValueOnce({ members: v2ForcedMembers });

      const metaEvents: SyncMetadata[] = [];

      // 1. Cold cache (v1)
      const first = await fetchAllAnggotaPaged({
        onSyncMeta: (meta) => metaEvents.push(meta),
      });
      expect(first).toEqual(v1Members);
      expect(mockedApiFetch).toHaveBeenCalledTimes(1);
      expect(mockedApiFetch).toHaveBeenCalledWith('/api/members', { method: 'GET' });
      expect(fetchSpy).toHaveBeenCalledWith(
        '/api/sync/versions?tables=anggota',
        expect.objectContaining({ method: 'GET', credentials: 'include', cache: 'no-store' })
      );
      expect(metaEvents[0]).toMatchObject({ version: 1, source: 'network' });

      // 2. Warm reload (still v1) -> 0 calls to /api/members
      const second = await getAnggota({
        onSyncMeta: (meta) => metaEvents.push(meta),
      });
      expect(second).toEqual(v1Members);
      expect(mockedApiFetch).toHaveBeenCalledTimes(1);
      expect(metaEvents[1]).toMatchObject({ version: 1, source: 'cache' });

      // 3. Prefetched versions reuse cache with 0 fetch & 0 apiFetch calls
      const fetchCallsBeforePrefetch = fetchSpy.mock.calls.length;
      const prefetched = await fetchAnggota({
        prefetchedVersions: { versions: { anggota: 1 }, updatedAt: {} },
        onSyncMeta: (meta) => metaEvents.push(meta),
      });
      expect(prefetched).toEqual(v1Members);
      expect(mockedApiFetch).toHaveBeenCalledTimes(1);
      expect(fetchSpy).toHaveBeenCalledTimes(fetchCallsBeforePrefetch);
      expect(metaEvents[2]).toMatchObject({ version: 1, source: 'cache' });

      // 4. Server version bumped to v2 -> re-fetches /api/members once
      serverVersions.anggota = 2;
      const third = await fetchAllAnggotaPaged({
        onSyncMeta: (meta) => metaEvents.push(meta),
      });
      expect(third).toEqual(v2Members);
      expect(mockedApiFetch).toHaveBeenCalledTimes(2);
      expect(metaEvents[3]).toMatchObject({ version: 2, source: 'network' });

      // 5. forceRefresh: true while still v2 -> re-fetches /api/members once
      const forced = await fetchAllAnggotaPaged({
        forceRefresh: true,
        onSyncMeta: (meta) => metaEvents.push(meta),
      });
      expect(forced).toEqual(v2ForcedMembers);
      expect(mockedApiFetch).toHaveBeenCalledTimes(3);
      expect(metaEvents[4]).toMatchObject({ version: 2, source: 'network' });
    });

    it('fails open to /api/members when /api/sync/versions fails and keeps zero-arg callers compatible', async () => {
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Sync endpoint offline')));
      const fallbackMembers: Anggota[] = [{ id: 'm-open', nrp: '9001', nama: 'Fail Open' }];
      mockedApiFetch.mockResolvedValueOnce({ members: fallbackMembers });

      const metaEvents: SyncMetadata[] = [];
      const data = await fetchAllAnggotaPaged({
        onSyncMeta: (meta) => metaEvents.push(meta),
      });

      expect(data).toEqual(fallbackMembers);
      expect(mockedApiFetch).toHaveBeenCalledTimes(1);
      expect(metaEvents[0]).toMatchObject({ version: 0, source: 'network' });

      // Zero-arg legacy caller also works cleanly on fail-open
      mockedApiFetch.mockResolvedValueOnce({ members: fallbackMembers });
      const legacyData = await fetchAllAnggotaPaged();
      expect(legacyData).toEqual(fallbackMembers);
      expect(mockedApiFetch).toHaveBeenCalledTimes(2);
    });
  });

  describe('mutation cache invalidation across member-domain services', () => {
    async function primeAnggotaCache(initialMembers: Anggota[]) {
      await clearAllMasterSyncCache();
      mockedApiFetch.mockReset();
      mockedApiFetch.mockResolvedValueOnce({ members: initialMembers });
      const loaded = await fetchAllAnggotaPaged();
      expect(loaded).toEqual(initialMembers);
      expect(mockedApiFetch).toHaveBeenCalledTimes(1);

      // Confirm cache is warm before mutation (0 extra /api/members calls)
      const warm = await fetchAllAnggotaPaged();
      expect(warm).toEqual(initialMembers);
      expect(mockedApiFetch).toHaveBeenCalledTimes(1);
    }

    async function assertAnggotaCacheInvalidated(expectedMembersAfter: Anggota[]) {
      // Server version intentionally stays at v1 to prove local cache was explicitly cleared
      mockedApiFetch.mockResolvedValueOnce({ members: expectedMembersAfter });
      const meta: SyncMetadata[] = [];
      const reloaded = await fetchAllAnggotaPaged({
        onSyncMeta: (m) => meta.push(m),
      });
      expect(reloaded).toEqual(expectedMembersAfter);
      expect(meta[0]).toMatchObject({ version: 1, source: 'network' });
    }

    it('invalidates anggota cache after createMember, addAnggota, updateAnggota, updateMemberSuspensionStatus, and deleteAnggota', async () => {
      const base: Anggota[] = [{ id: 'm-1', nrp: '101', nama: 'Awal' }];
      const updatedList: Anggota[] = [{ id: 'm-1', nrp: '101', nama: 'Baru' }];

      // createMember
      await primeAnggotaCache(base);
      mockedApiFetch.mockResolvedValueOnce({
        success: true,
        member: { id: 'm-2', nrp: '102', nama: 'Created' },
      });
      await createMember({ nrp: '102', nama: 'Created' });
      await assertAnggotaCacheInvalidated(updatedList);

      // addAnggota
      mockedApiFetch.mockReset();
      await primeAnggotaCache(base);
      mockedApiFetch.mockResolvedValueOnce({
        success: true,
        member: { id: 'm-3', nrp: '103', nama: 'Added' },
      });
      await addAnggota({ nrp: '103', nama: 'Added' });
      await assertAnggotaCacheInvalidated(updatedList);

      // updateAnggota
      mockedApiFetch.mockReset();
      await primeAnggotaCache(base);
      mockedApiFetch.mockResolvedValueOnce({
        success: true,
        member: { id: 'm-1', nrp: '101', nama: 'Updated' },
      });
      await updateAnggota('m-1', { nama: 'Updated' });
      await assertAnggotaCacheInvalidated(updatedList);

      // updateMemberSuspensionStatus
      mockedApiFetch.mockReset();
      await primeAnggotaCache(base);
      mockedApiFetch.mockResolvedValueOnce({ success: true });
      await updateMemberSuspensionStatus({
        memberId: 'm-1',
        memberName: 'Awal',
        memberNrp: '101',
        oldStatus: 'ACTIVE',
        newStatus: 'SUSPENDED',
        reason: 'Cuti Khusus',
      });
      await assertAnggotaCacheInvalidated(updatedList);

      // deleteAnggota
      mockedApiFetch.mockReset();
      await primeAnggotaCache(base);
      mockedApiFetch.mockResolvedValueOnce({ success: true });
      await deleteAnggota('m-1');
      await assertAnggotaCacheInvalidated([]);
    });

    it('invalidates anggota cache after importMembersChunked and resetAllMembersData', async () => {
      const base: Anggota[] = [{ id: 'm-1', nrp: '101', nama: 'Awal' }];

      // importMembersChunked
      await primeAnggotaCache(base);
      mockedApiFetch.mockResolvedValueOnce({
        success: true,
        successCount: 1,
        failedCount: 0,
        errors: [],
      });
      await importMembersChunked([{ nrp: '201', nama: 'Massal' }]);
      await assertAnggotaCacheInvalidated([{ id: 'm-2', nrp: '201', nama: 'Massal' }]);

      // resetAllMembersData
      mockedApiFetch.mockReset();
      await primeAnggotaCache(base);
      mockedApiFetch
        .mockResolvedValueOnce({ success: true, members_deleted: 1 })
        .mockResolvedValueOnce({ synced: true });
      await resetAllMembersData(RESET_MEMBERS_CONFIRMATION_PHRASE);
      await assertAnggotaCacheInvalidated([]);
    });

    it('invalidates anggota (and conditionally deposit_types & loan_types) after executeMigration', async () => {
      const depositFetcher = vi.fn().mockResolvedValue([{ id: 'dt-1', code: 'SW' }]);
      const loanFetcher = vi.fn().mockResolvedValue([{ id: 'lt-1', code: 'REG' }]);

      await primeAnggotaCache([{ id: 'm-1', nrp: '101', nama: 'Awal' }]);
      await loadSyncedMasterData({ tableName: 'deposit_types', fetcher: depositFetcher });
      await loadSyncedMasterData({ tableName: 'loan_types', fetcher: loanFetcher });
      expect(depositFetcher).toHaveBeenCalledTimes(1);
      expect(loanFetcher).toHaveBeenCalledTimes(1);

      // 1. Migration without savings or loans invalidates ONLY anggota
      mockedApiFetch.mockResolvedValueOnce({ success: true, processedCount: 1 });
      await executeMigration({
        rows: [makeMigrationRow({ nrp: '301', nama: 'Tanpa Saldo' })],
        errors: [],
      });

      await assertAnggotaCacheInvalidated([{ id: 'm-301', nrp: '301', nama: 'Tanpa Saldo' }]);

      const depWarm = await loadSyncedMasterData({
        tableName: 'deposit_types',
        fetcher: depositFetcher,
      });
      const loanWarm = await loadSyncedMasterData({
        tableName: 'loan_types',
        fetcher: loanFetcher,
      });
      expect(depWarm.source).toBe('cache');
      expect(loanWarm.source).toBe('cache');
      expect(depositFetcher).toHaveBeenCalledTimes(1);
      expect(loanFetcher).toHaveBeenCalledTimes(1);

      // 2. Migration WITH positive savings & loan amount invalidates anggota, deposit_types, and loan_types
      mockedApiFetch.mockResolvedValueOnce({ success: true, processedCount: 1 });
      await executeMigration({
        rows: [
          makeMigrationRow({
            nrp: '302',
            nama: 'Dengan Simpanan & Pinjaman',
            jumlah_simpanan_wajib: 50000,
            jumlah_pinjaman: 3000000,
          }),
        ],
        errors: [],
      });

      await assertAnggotaCacheInvalidated([
        { id: 'm-302', nrp: '302', nama: 'Dengan Simpanan & Pinjaman' },
      ]);

      const depAfter = await loadSyncedMasterData({
        tableName: 'deposit_types',
        fetcher: depositFetcher,
      });
      const loanAfter = await loadSyncedMasterData({
        tableName: 'loan_types',
        fetcher: loanFetcher,
      });
      expect(depAfter.source).toBe('network');
      expect(loanAfter.source).toBe('network');
      expect(depositFetcher).toHaveBeenCalledTimes(2);
      expect(loanFetcher).toHaveBeenCalledTimes(2);
    });

    it('invalidates anggota cache after settlementService mutations, executeSystemTransactionalReset, and salary reconciliation', async () => {
      const base: Anggota[] = [{ id: 'm-1', nrp: '101', nama: 'Awal' }];
      const updatedList: Anggota[] = [{ id: 'm-1', nrp: '101', nama: 'Updated' }];

      // settlementService.processInstantPayoff
      await primeAnggotaCache(base);
      mockedApiFetch.mockResolvedValueOnce({ success: true });
      await settlementService.processInstantPayoff('m-1', 'TUNAI', 'Lunas seketika');
      await assertAnggotaCacheInvalidated(updatedList);

      // settlementService.processDebtorTransition
      mockedApiFetch.mockReset();
      await primeAnggotaCache(base);
      mockedApiFetch.mockResolvedValueOnce({ success: true });
      await settlementService.processDebtorTransition('m-1', 'Transisi piutang');
      await assertAnggotaCacheInvalidated(updatedList);

      // settlementService.processClearance
      mockedApiFetch.mockReset();
      await primeAnggotaCache(base);
      mockedApiFetch.mockResolvedValueOnce({ success: true });
      await settlementService.processClearance('m-1');
      await assertAnggotaCacheInvalidated(updatedList);

      // executeSystemTransactionalReset
      mockedApiFetch.mockReset();
      await primeAnggotaCache(base);
      mockedApiFetch.mockResolvedValueOnce({
        success: true,
        truncated_count: 11,
        truncated_tables: ['loans'],
        preserved_tables: ['anggota'],
        restored_members_count: 1,
      });
      await executeSystemTransactionalReset(RESET_CONFIRMATION_PHRASE);
      await assertAnggotaCacheInvalidated(updatedList);

      // applySalaryReconciliation
      mockedApiFetch.mockReset();
      await primeAnggotaCache(base);
      mockedApiFetch.mockResolvedValueOnce({ success: true, updatedCount: 1 });
      await applySalaryReconciliation([{ nrp: '101', gaji_pokok: 6500000, take_home_pay: 6500000 }]);
      await assertAnggotaCacheInvalidated(updatedList);

      // confirmSalaryReconciliation
      mockedApiFetch.mockReset();
      await primeAnggotaCache(base);
      mockedApiFetch.mockResolvedValueOnce({ success: true, updatedCount: 1 });
      await confirmSalaryReconciliation([
        {
          nrp: '101',
          gaji_pokok: 7000000,
          take_home_pay: 7000000,
          final_account_number: null,
        },
      ]);
      await assertAnggotaCacheInvalidated(updatedList);
    });

    it('preserves cached anggota data if a mutation fails before succeeding on D1', async () => {
      const base: Anggota[] = [{ id: 'm-1', nrp: '101', nama: 'Tetap Tersimpan' }];
      await primeAnggotaCache(base);

      mockedApiFetch.mockRejectedValueOnce(new Error('D1 constraint error'));
      await expect(createMember({ nrp: '101', nama: 'Duplicate' })).rejects.toThrow(
        'D1 constraint error'
      );

      // Next fetch still reads from warm cache (0 additional apiFetch calls)
      const meta: SyncMetadata[] = [];
      const stillCached = await fetchAllAnggotaPaged({
        onSyncMeta: (m) => meta.push(m),
      });
      expect(stillCached).toEqual(base);
      expect(meta[0]).toMatchObject({ version: 1, source: 'cache' });
      expect(mockedApiFetch).toHaveBeenCalledTimes(2); // 1 initial GET + 1 failed POST
    });
  });
});
