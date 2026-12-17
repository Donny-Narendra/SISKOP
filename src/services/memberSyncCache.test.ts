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
  getCachedMasterIfFresh,
  invalidateMasterCache,
  loadSyncedMasterData,
  VERSION_CHECK_COOLDOWN_MS,
  type SyncMetadata,
} from '../utils/masterSyncCache';
import {
  addAnggota,
  createMember,
  deleteAnggota,
  fetchAllAnggotaPaged,
  fetchAnggota,
  getAnggota,
  getSyncedActiveMembers,
  getSyncedMembers,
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
      let nowMs = 1_700_000_000_000;
      vi.spyOn(Date, 'now').mockImplementation(() => nowMs);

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

      // 4. Server version bumped to v2 after cooldown expires -> re-fetches /api/members once
      nowMs += VERSION_CHECK_COOLDOWN_MS + 1;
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

    it('patches anggota cache in-place after createMember, updateAnggota, and deleteAnggota (0 full reload) and invalidates on fallback', async () => {
      const base: Anggota[] = [{ id: 'm-1', nrp: '101', nama: 'Awal' }];
      const updatedList: Anggota[] = [{ id: 'm-1', nrp: '101', nama: 'Baru' }];

      // createMember -> patches in-place (0 extra GET /api/members)
      await primeAnggotaCache(base);
      mockedApiFetch.mockResolvedValueOnce({
        success: true,
        member: { id: 'm-2', nrp: '102', nama: 'Created' },
        sync_version: 2,
      });
      await createMember({ nrp: '102', nama: 'Created' });
      const metaAfterCreate: SyncMetadata[] = [];
      const afterCreate = await fetchAllAnggotaPaged({
        onSyncMeta: (m) => metaAfterCreate.push(m),
      });
      expect(afterCreate.map((m) => m.id)).toEqual(['m-1', 'm-2']);
      expect(metaAfterCreate[0]).toMatchObject({ version: 2, source: 'cache' });

      // addAnggota -> still invalidates
      mockedApiFetch.mockReset();
      await primeAnggotaCache(base);
      mockedApiFetch.mockResolvedValueOnce({
        success: true,
        member: { id: 'm-3', nrp: '103', nama: 'Added' },
      });
      await addAnggota({ nrp: '103', nama: 'Added' });
      await assertAnggotaCacheInvalidated(updatedList);

      // updateAnggota -> patches in-place (0 extra GET /api/members)
      mockedApiFetch.mockReset();
      await primeAnggotaCache(base);
      mockedApiFetch.mockResolvedValueOnce({
        success: true,
        member: { id: 'm-1', nrp: '101', nama: 'Updated' },
        sync_version: 3,
      });
      await updateAnggota('m-1', { nama: 'Updated' });
      const metaAfterUpdate: SyncMetadata[] = [];
      const afterUpdate = await fetchAllAnggotaPaged({
        onSyncMeta: (m) => metaAfterUpdate.push(m),
      });
      expect(afterUpdate).toEqual([{ id: 'm-1', nrp: '101', nama: 'Updated' }]);
      expect(metaAfterUpdate[0]).toMatchObject({ version: 3, source: 'cache' });

      // updateMemberSuspensionStatus (without member payload -> fallback invalidate)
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

      // deleteAnggota -> patches in-place (0 extra GET /api/members)
      mockedApiFetch.mockReset();
      await primeAnggotaCache(base);
      mockedApiFetch.mockResolvedValueOnce({ success: true, deletedId: 'm-1', sync_version: 4 });
      await deleteAnggota('m-1');
      const metaAfterDelete: SyncMetadata[] = [];
      const afterDelete = await fetchAllAnggotaPaged({
        onSyncMeta: (m) => metaAfterDelete.push(m),
      });
      expect(afterDelete).toEqual([]);
      expect(metaAfterDelete[0]).toMatchObject({ version: 4, source: 'cache' });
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

  describe('getSyncedMembers & getSyncedActiveMembers', () => {
    it('shares the single anggota cache entry within 15s (1 /api/members & 1 /api/sync/versions) and filters active members in memory', async () => {
      let nowMs = 1_700_000_500_000;
      vi.spyOn(Date, 'now').mockImplementation(() => nowMs);

      const fullDataset: Anggota[] = [
        {
          id: 'm-active-1',
          nomor_referensi: 'REF-001',
          nrp: '100001',
          nama: 'Kopda Aktif Satu',
          satker: 'PITU',
          thp: 5200000,
          master_thp: 5500000,
          take_home_pay: 5200000,
          angsuran_lain_lain: 250000,
          membership_status: 'ACTIVE',
          status: 'aktif',
          bank_account_number: '1122334455',
        },
        {
          id: 'm-active-2',
          nomor_referensi: '002',
          nrp: '100002',
          nama: 'Sertu Aktif Legacy',
          satker: 'NGAWI',
          master_thp: 4800000,
          take_home_pay: 4800000,
          membership_status: undefined,
          status: 'AKTIF',
          bank_account_number: null,
        },
        {
          id: 'm-active-3',
          nomor_referensi: '003',
          nrp: '100003',
          nama: 'Serka Kosong Status',
          satker: 'GENENG',
          master_thp: 6000000,
          take_home_pay: 6000000,
          status: '',
          bank_account_number: '9988776655',
        },
        {
          id: 'm-resigned',
          nomor_referensi: '004',
          nrp: '100004',
          nama: 'Anggota Resigned',
          satker: 'PITU',
          membership_status: 'RESIGNED',
          status: 'nonaktif',
        },
        {
          id: 'm-suspended',
          nomor_referensi: '005',
          nrp: '100005',
          nama: 'Anggota Suspended',
          satker: 'PITU',
          membership_status: 'SUSPENDED',
          status: 'aktif',
        },
        {
          id: 'm-pending',
          nomor_referensi: '006',
          nrp: '100006',
          nama: 'Anggota Pending Resigned',
          membership_status: 'PENDING_RESIGNED',
          status: 'aktif',
        },
        {
          id: 'm-ready',
          nomor_referensi: '007',
          nrp: '100007',
          nama: 'Anggota Ready To Resign',
          membership_status: 'READY_TO_RESIGN',
          status: 'aktif',
        },
        {
          id: 'm-blocked',
          nomor_referensi: '008',
          nrp: '100008',
          nama: 'Anggota Blocked',
          membership_status: 'BLOCKED',
          status: 'aktif',
        },
        {
          id: 'm-nonaktif',
          nomor_referensi: '009',
          nrp: '100009',
          nama: 'Anggota Nonaktif',
          membership_status: 'ACTIVE',
          status: 'nonaktif',
        },
      ];

      mockedApiFetch.mockResolvedValueOnce({ members: fullDataset });

      const allMeta: SyncMetadata[] = [];
      const allMembers = await getSyncedMembers({
        onSyncMeta: (meta) => allMeta.push(meta),
      });
      expect(allMembers).toHaveLength(fullDataset.length);
      expect(allMeta[0]).toMatchObject({ version: 1, source: 'network' });

      // Within 15s cooldown -> getSyncedActiveMembers reuses 'anggota' cache with 0 extra network calls
      nowMs += 4_000;
      const activeMeta: SyncMetadata[] = [];
      const activeMembers = await getSyncedActiveMembers({
        onSyncMeta: (meta) => activeMeta.push(meta),
      });

      expect(mockedApiFetch).toHaveBeenCalledTimes(1);
      expect(mockedApiFetch).toHaveBeenCalledWith('/api/members', { method: 'GET' });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(fetchSpy).toHaveBeenCalledWith(
        '/api/sync/versions?tables=anggota',
        expect.objectContaining({ method: 'GET' })
      );
      expect(activeMeta[0]).toMatchObject({ version: 1, source: 'cache' });

      // Active-only filtering excludes RESIGNED, SUSPENDED, PENDING_RESIGNED, READY_TO_RESIGN, BLOCKED, NONAKTIF
      expect(activeMembers.map((m) => m.id)).toEqual([
        'm-active-1',
        'm-active-2',
        'm-active-3',
      ]);

      // All required columns preserved untouched on both getSyncedMembers & getSyncedActiveMembers
      expect(allMembers[0]).toEqual(fullDataset[0]);
      expect(activeMembers[0]).toEqual({
        id: 'm-active-1',
        nomor_referensi: 'REF-001',
        nrp: '100001',
        nama: 'Kopda Aktif Satu',
        satker: 'PITU',
        thp: 5200000,
        master_thp: 5500000,
        take_home_pay: 5200000,
        angsuran_lain_lain: 250000,
        membership_status: 'ACTIVE',
        status: 'aktif',
        bank_account_number: '1122334455',
      });

      // Underlying single 'anggota' cache still retains the full dataset (no partial active-only overwrite)
      const rawCached = await getCachedMasterIfFresh<Anggota[]>('anggota', 1);
      expect(rawCached?.data).toHaveLength(fullDataset.length);
    });

    it('bypasses 15s cooldown on forceRefresh: true and resets cooldown on invalidateMasterCache & clearAllMasterSyncCache', async () => {
      let nowMs = 1_700_000_600_000;
      vi.spyOn(Date, 'now').mockImplementation(() => nowMs);

      const batch1: Anggota[] = [
        { id: 'm-1', nrp: '101', nama: 'Anggota Satu', status: 'aktif', membership_status: 'ACTIVE' },
      ];
      const batch2: Anggota[] = [
        { id: 'm-1', nrp: '101', nama: 'Anggota Satu Segar', status: 'aktif', membership_status: 'ACTIVE' },
      ];
      const batch3: Anggota[] = [
        { id: 'm-1', nrp: '101', nama: 'Anggota Setelah Invalidate', status: 'aktif', membership_status: 'ACTIVE' },
      ];
      const batch4: Anggota[] = [
        { id: 'm-1', nrp: '101', nama: 'Anggota Setelah ClearAll', status: 'aktif', membership_status: 'ACTIVE' },
      ];

      mockedApiFetch
        .mockResolvedValueOnce({ members: batch1 })
        .mockResolvedValueOnce({ members: batch2 })
        .mockResolvedValueOnce({ members: batch3 })
        .mockResolvedValueOnce({ members: batch4 });

      // 1. Initial load
      const r1 = await getSyncedActiveMembers();
      expect(r1).toEqual(batch1);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(mockedApiFetch).toHaveBeenCalledTimes(1);

      // 2. forceRefresh: true within 2s bypasses cooldown -> hits /api/sync/versions & /api/members
      nowMs += 2_000;
      const r2 = await getSyncedActiveMembers({ forceRefresh: true });
      expect(r2).toEqual(batch2);
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(mockedApiFetch).toHaveBeenCalledTimes(2);

      // 3. invalidateMasterCache('anggota') within 2s resets cooldown -> hits server immediately
      nowMs += 2_000;
      await invalidateMasterCache('anggota');
      const r3 = await getSyncedActiveMembers();
      expect(r3).toEqual(batch3);
      expect(fetchSpy).toHaveBeenCalledTimes(3);
      expect(mockedApiFetch).toHaveBeenCalledTimes(3);

      // 4. clearAllMasterSyncCache() within 2s resets cooldown -> hits server immediately
      nowMs += 2_000;
      await clearAllMasterSyncCache();
      const r4 = await getSyncedActiveMembers();
      expect(r4).toEqual(batch4);
      expect(fetchSpy).toHaveBeenCalledTimes(4);
      expect(mockedApiFetch).toHaveBeenCalledTimes(4);
    });
  });
});
