import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_REPLACED_CODE, SESSION_REPLACED_EVENT } from '../lib/apiClient';
import { getDataOrigin } from './dataOrigin';
import {
  ACTIVE_FLEXIBLE_CREDITS_SYNC_ENDPOINT,
  ACTIVE_LOANS_SYNC_ENDPOINT,
  clearAllMasterSyncCache,
  extractActiveLoansPayload,
  extractFlexibleCreditsPayload,
  getCachedMasterIfFresh,
  getCachedMasterSnapshot,
  getCachedMasterWithinCooldown,
  getServerSyncVersions,
  invalidateMasterCache,
  LEGACY_POS_CATALOG_CACHE_KEY,
  LEGACY_SAVINGS_RATE_TIERS_CACHE_KEY,
  loadOrDeltaSyncMasterData,
  loadSyncedMasterData,
  markMasterVersionChecked,
  MASTER_SYNC_DB_NAME,
  MASTER_SYNC_DB_VERSION,
  MASTER_SYNC_STORE_NAME,
  MASTER_SYNC_TABLE_CONFIGS,
  patchCachedMasterData,
  patchCachedProductRows,
  patchCachedProductStocks,
  patchCachedPurchaseRows,
  removeCachedProductRows,
  syncProductsDeltaCache,
  syncPurchasesDeltaCache,
  VERSION_CHECK_COOLDOWN_MS,
  type SyncMasterTable,
} from './masterSyncCache';

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function mockFetchJson(body: unknown, status = 200) {
  return vi.fn().mockImplementation(() => Promise.resolve(makeJsonResponse(body, status)));
}

function createMockIndexedDB(options?: { failOnOpen?: boolean; failOnPut?: boolean }) {
  const backingStore = new Map<string, unknown>();
  const storeNames = new Set<string>();
  const spies = {
    open: vi.fn(),
    createObjectStore: vi.fn(),
    put: vi.fn(),
    get: vi.fn(),
    delete: vi.fn(),
    clear: vi.fn(),
  };

  const makeRequest = <T>(executor: () => T, forceError?: boolean): IDBRequest<T> => {
    const req = {
      result: undefined as unknown as T,
      error: null,
      onsuccess: null as ((ev: Event) => void) | null,
      onerror: null as ((ev: Event) => void) | null,
    } as unknown as IDBRequest<T>;

    queueMicrotask(() => {
      if (forceError) {
        (req as unknown as { error: Error }).error = new Error('IDB request failed');
        req.onerror?.({} as Event);
        return;
      }
      try {
        (req as unknown as { result: T }).result = executor();
        req.onsuccess?.({} as Event);
      } catch (err) {
        (req as unknown as { error: unknown }).error = err;
        req.onerror?.({} as Event);
      }
    });

    return req;
  };

  const db = {
    objectStoreNames: {
      contains: (name: string) => storeNames.has(name),
    },
    createObjectStore: (name: string, opts?: IDBObjectStoreParameters) => {
      spies.createObjectStore(name, opts);
      storeNames.add(name);
      return {};
    },
    transaction: (_storeName: string, _mode: IDBTransactionMode) => {
      const store = {
        get: (key: string) => {
          spies.get(key);
          return makeRequest(() => backingStore.get(key));
        },
        put: (value: { tableName: string }) => {
          spies.put(value);
          return makeRequest(() => {
            backingStore.set(value.tableName, value);
            return value.tableName;
          }, options?.failOnPut);
        },
        delete: (key: string) => {
          spies.delete(key);
          return makeRequest(() => {
            backingStore.delete(key);
            return undefined;
          });
        },
        clear: () => {
          spies.clear();
          return makeRequest(() => {
            backingStore.clear();
            return undefined;
          });
        },
      };
      return {
        objectStore: () => store,
        onerror: null,
        onabort: null,
      };
    },
    close: vi.fn(),
    onversionchange: null,
    onclose: null,
  };

  const idbFactory = {
    open: (name: string, version?: number) => {
      spies.open(name, version);
      const req = {
        result: db,
        error: null,
        onupgradeneeded: null as ((ev: IDBVersionChangeEvent) => void) | null,
        onsuccess: null as ((ev: Event) => void) | null,
        onerror: null as ((ev: Event) => void) | null,
        onblocked: null as ((ev: Event) => void) | null,
      } as unknown as IDBOpenDBRequest;

      queueMicrotask(() => {
        if (options?.failOnOpen) {
          (req as unknown as { error: Error }).error = new Error('IDB open blocked');
          req.onerror?.({} as Event);
          return;
        }
        if (!storeNames.has(MASTER_SYNC_STORE_NAME)) {
          req.onupgradeneeded?.({} as IDBVersionChangeEvent);
        }
        req.onsuccess?.({} as Event);
      });

      return req;
    },
  } as unknown as IDBFactory;

  return { idbFactory, backingStore, storeNames, spies };
}

describe('masterSyncCache', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    await clearAllMasterSyncCache();
  });

  afterEach(async () => {
    await clearAllMasterSyncCache();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('performs cold network fetch, caches result, and serves cache hit on matching version with 0 fetcher calls', async () => {
    const fetchMock = mockFetchJson({
      versions: { anggota: 1 },
      updatedAt: { anggota: '2026-12-12T01:00:00Z' },
    });
    vi.stubGlobal('fetch', fetchMock);

    const payloadV1 = [{ id: 'm1', nama: 'Budi' }];
    const fetcher = vi.fn().mockResolvedValue(payloadV1);

    // 1. Cold cache
    const firstResult = await loadSyncedMasterData({
      tableName: 'anggota',
      fetcher,
    });

    expect(firstResult.data).toEqual(payloadV1);
    expect(firstResult.version).toBe(1);
    expect(firstResult.source).toBe('network');
    expect(typeof firstResult.syncedAt).toBe('string');
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/sync/versions?tables=anggota',
      expect.objectContaining({
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
      })
    );

    // 2. Warm cache hit at version 1
    fetcher.mockClear();
    const secondResult = await loadSyncedMasterData({
      tableName: 'anggota',
      fetcher,
    });

    expect(secondResult.data).toEqual(payloadV1);
    expect(secondResult.version).toBe(1);
    expect(secondResult.source).toBe('cache');
    expect(secondResult.syncedAt).toBe(firstResult.syncedAt);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('re-fetches when server version bumps and when forceRefresh is true', async () => {
    let nowMs = 1_700_000_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => nowMs);

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        makeJsonResponse({ versions: { anggota: 1 }, updatedAt: { anggota: 't1' } })
      )
      .mockResolvedValueOnce(
        makeJsonResponse({ versions: { anggota: 2 }, updatedAt: { anggota: 't2' } })
      )
      .mockResolvedValueOnce(
        makeJsonResponse({ versions: { anggota: 2 }, updatedAt: { anggota: 't2' } })
      );
    vi.stubGlobal('fetch', fetchMock);

    const v1Data = [{ id: 'm1', nama: 'Lama' }];
    const v2Data = [{ id: 'm1', nama: 'Baru' }];
    const v2ForcedData = [{ id: 'm1', nama: 'Paksa Segar' }];

    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(v1Data)
      .mockResolvedValueOnce(v2Data)
      .mockResolvedValueOnce(v2ForcedData);

    // Cold v1
    const res1 = await loadSyncedMasterData({ tableName: 'anggota', fetcher });
    expect(res1).toMatchObject({ data: v1Data, version: 1, source: 'network' });

    // Advance past 15s cooldown so server bump to v2 is detected
    nowMs += VERSION_CHECK_COOLDOWN_MS + 1;

    // Server bumped to v2 -> invalidates stale v1 and re-fetches
    const res2 = await loadSyncedMasterData({ tableName: 'anggota', fetcher });
    expect(res2).toMatchObject({ data: v2Data, version: 2, source: 'network' });
    expect(fetcher).toHaveBeenCalledTimes(2);

    // Next check at v2 hits cache (within cooldown)
    const res2Cached = await loadSyncedMasterData({ tableName: 'anggota', fetcher });
    expect(res2Cached).toMatchObject({ data: v2Data, version: 2, source: 'cache' });
    expect(fetcher).toHaveBeenCalledTimes(2);

    // forceRefresh: true bypasses warm v2 cache & cooldown
    const resForced = await loadSyncedMasterData({
      tableName: 'anggota',
      fetcher,
      forceRefresh: true,
    });
    expect(resForced).toMatchObject({ data: v2ForcedData, version: 2, source: 'network' });
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('deduplicates concurrent in-flight getServerSyncVersions calls including subset coverage', async () => {
    let resolveFetch!: (res: Response) => void;
    const fetchMock = vi.fn().mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        })
    );
    vi.stubGlobal('fetch', fetchMock);

    const p1 = getServerSyncVersions(['loan_types', 'deposit_types']);
    const p2 = getServerSyncVersions(['deposit_types', 'loan_types']);
    const pSubset = getServerSyncVersions(['deposit_types']);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/sync/versions?tables=deposit_types%2Cloan_types',
      expect.objectContaining({
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
      })
    );

    resolveFetch(
      makeJsonResponse({
        versions: { deposit_types: 4, loan_types: 7 },
        updatedAt: { deposit_types: '2026-12-12T00:00:00Z', loan_types: '2026-12-12T00:00:00Z' },
      })
    );

    const [r1, r2, rSubset] = await Promise.all([p1, p2, pSubset]);
    expect(r1?.versions).toEqual({ deposit_types: 4, loan_types: 7 });
    expect(r2).toEqual(r1);
    expect(rSubset).toEqual(r1);

    // Empty table list resolves immediately without fetch
    const empty = await getServerSyncVersions([]);
    expect(empty).toEqual({ versions: {}, updatedAt: {} });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('uses prefetchedVersions without extra version fetch and supports getCachedMasterIfFresh', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const fetcher = vi.fn().mockResolvedValue([{ id: 'lt-1', name: 'Reguler' }]);
    const result = await loadSyncedMasterData({
      tableName: 'loan_types',
      fetcher,
      prefetchedVersions: {
        versions: { loan_types: 3 },
        updatedAt: { loan_types: '2026-12-12T00:00:00Z' },
      },
    });

    expect(result).toMatchObject({
      data: [{ id: 'lt-1', name: 'Reguler' }],
      version: 3,
      source: 'network',
    });
    expect(fetchMock).not.toHaveBeenCalled();

    const freshHit = await getCachedMasterIfFresh('loan_types', 3);
    expect(freshHit).toMatchObject({
      data: [{ id: 'lt-1', name: 'Reguler' }],
      version: 3,
      source: 'cache',
    });

    const staleMiss = await getCachedMasterIfFresh('loan_types', 4);
    expect(staleMiss).toBeNull();
  });

  it('fails open without throwing when fetch rejects, returns 500, or returns invalid payload', async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error('Network offline'))
      .mockResolvedValueOnce(makeJsonResponse({ error: 'Internal Server Error' }, 500))
      .mockResolvedValueOnce(makeJsonResponse({}));
    vi.stubGlobal('fetch', fetchMock);

    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(['net-1'])
      .mockResolvedValueOnce(['net-2'])
      .mockResolvedValueOnce(['net-3']);

    const r1 = await loadSyncedMasterData({ tableName: 'anggota', fetcher });
    const r2 = await loadSyncedMasterData({ tableName: 'anggota', fetcher });
    const r3 = await loadSyncedMasterData({ tableName: 'anggota', fetcher });

    expect(r1).toMatchObject({ data: ['net-1'], version: 0, source: 'network' });
    expect(r2).toMatchObject({ data: ['net-2'], version: 0, source: 'network' });
    expect(r3).toMatchObject({ data: ['net-3'], version: 0, source: 'network' });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('dispatches SESSION_REPLACED_EVENT and fails open on 401 SESSION_REPLACED', async () => {
    const dispatched: Event[] = [];
    vi.stubGlobal('window', {
      dispatchEvent: vi.fn((ev: Event) => {
        dispatched.push(ev);
        return true;
      }),
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        makeJsonResponse(
          {
            error: 'Sesi Anda telah digantikan.',
            code: SESSION_REPLACED_CODE,
          },
          401
        )
      )
    );

    const versions = await getServerSyncVersions(['anggota']);
    expect(versions).toBeNull();
    expect(dispatched).toHaveLength(1);
    const customEvent = dispatched[0] as CustomEvent<{ message?: string }>;
    expect(customEvent.type).toBe(SESSION_REPLACED_EVENT);
    expect(customEvent.detail?.message).toBe('Sesi Anda telah digantikan.');
  });

  it('invalidates single table selectively and purges all tables on clearAllMasterSyncCache', async () => {
    vi.stubGlobal(
      'fetch',
      mockFetchJson({
        versions: { anggota: 1, deposit_types: 1 },
        updatedAt: {},
      })
    );

    const anggotaFetcher = vi.fn().mockResolvedValue(['A']);
    const depositFetcher = vi.fn().mockResolvedValue(['D']);

    await loadSyncedMasterData({ tableName: 'anggota', fetcher: anggotaFetcher });
    await loadSyncedMasterData({ tableName: 'deposit_types', fetcher: depositFetcher });

    // Invalidate only 'anggota'
    await invalidateMasterCache('anggota');

    await loadSyncedMasterData({ tableName: 'anggota', fetcher: anggotaFetcher });
    await loadSyncedMasterData({ tableName: 'deposit_types', fetcher: depositFetcher });

    expect(anggotaFetcher).toHaveBeenCalledTimes(2);
    expect(depositFetcher).toHaveBeenCalledTimes(1);

    // Purge ALL tables
    await clearAllMasterSyncCache();

    await loadSyncedMasterData({ tableName: 'anggota', fetcher: anggotaFetcher });
    await loadSyncedMasterData({ tableName: 'deposit_types', fetcher: depositFetcher });

    expect(anggotaFetcher).toHaveBeenCalledTimes(3);
    expect(depositFetcher).toHaveBeenCalledTimes(2);
  });

  it('persists, reads, invalidates, and clears via mocked globalThis.indexedDB objectStore', async () => {
    const mockIdb = createMockIndexedDB();
    vi.stubGlobal('indexedDB', mockIdb.idbFactory);
    vi.stubGlobal(
      'fetch',
      mockFetchJson({
        versions: { anggota: 5, deposit_types: 2 },
        updatedAt: { anggota: '2026-12-12T00:00:00Z' },
      })
    );

    // 1. Fresh DB triggers onupgradeneeded to create master_tables objectStore and persists via put()
    const depositFetcher = vi.fn().mockResolvedValue([{ id: 'dep-1' }]);
    const depositRes = await loadSyncedMasterData({
      tableName: 'deposit_types',
      fetcher: depositFetcher,
    });
    expect(depositRes.source).toBe('network');
    expect(mockIdb.spies.open).toHaveBeenCalledWith(
      MASTER_SYNC_DB_NAME,
      MASTER_SYNC_DB_VERSION
    );
    expect(mockIdb.spies.createObjectStore).toHaveBeenCalledWith(MASTER_SYNC_STORE_NAME, {
      keyPath: 'tableName',
    });
    expect(mockIdb.spies.put).toHaveBeenCalledWith(
      expect.objectContaining({
        tableName: 'deposit_types',
        version: 2,
        data: [{ id: 'dep-1' }],
      })
    );
    expect(mockIdb.backingStore.has('deposit_types')).toBe(true);

    // 2. Pre-populated IndexedDB entry is read via store.get() without calling fetcher()
    mockIdb.backingStore.set('anggota', {
      tableName: 'anggota',
      version: 5,
      data: [{ id: 'from-idb' }],
      syncedAt: '2026-12-12T00:00:00Z',
    });

    const anggotaFetcher = vi.fn().mockResolvedValue([{ id: 'from-network' }]);
    const idbReadResult = await loadSyncedMasterData({
      tableName: 'anggota',
      fetcher: anggotaFetcher,
    });

    expect(mockIdb.spies.get).toHaveBeenCalledWith('anggota');
    expect(anggotaFetcher).not.toHaveBeenCalled();
    expect(idbReadResult.data).toEqual([{ id: 'from-idb' }]);
    expect(idbReadResult.source).toBe('cache');

    // 3. Single invalidation deletes from IDB
    await invalidateMasterCache('anggota');
    expect(mockIdb.spies.delete).toHaveBeenCalledWith('anggota');
    expect(mockIdb.backingStore.has('anggota')).toBe(false);
    expect(mockIdb.backingStore.has('deposit_types')).toBe(true);

    // 4. Full purge clears IDB store
    await clearAllMasterSyncCache();
    expect(mockIdb.spies.clear).toHaveBeenCalled();
    expect(mockIdb.backingStore.size).toBe(0);
  });

  it('gracefully falls back to memory Map when indexedDB.open triggers onerror or put fails', async () => {
    const brokenOpenIdb = createMockIndexedDB({ failOnOpen: true });
    vi.stubGlobal('indexedDB', brokenOpenIdb.idbFactory);
    vi.stubGlobal(
      'fetch',
      mockFetchJson({
        versions: { anggota: 1, loan_types: 2 },
        updatedAt: {},
      })
    );

    const anggotaFetcher = vi.fn().mockResolvedValue([{ id: 'mem-1' }]);
    const first = await loadSyncedMasterData({ tableName: 'anggota', fetcher: anggotaFetcher });
    const second = await loadSyncedMasterData({ tableName: 'anggota', fetcher: anggotaFetcher });

    expect(first).toMatchObject({ data: [{ id: 'mem-1' }], version: 1, source: 'network' });
    expect(second).toMatchObject({ data: [{ id: 'mem-1' }], version: 1, source: 'cache' });
    expect(anggotaFetcher).toHaveBeenCalledTimes(1);

    // Also verify put failure (e.g., private-mode QuotaExceededError) falls back to memory Map
    const quotaIdb = createMockIndexedDB({ failOnPut: true });
    vi.stubGlobal('indexedDB', quotaIdb.idbFactory);
    const loanFetcher = vi.fn().mockResolvedValue([{ id: 'lt-quota' }]);

    const loan1 = await loadSyncedMasterData({ tableName: 'loan_types', fetcher: loanFetcher });
    const loan2 = await loadSyncedMasterData({ tableName: 'loan_types', fetcher: loanFetcher });

    expect(loan1).toMatchObject({ data: [{ id: 'lt-quota' }], version: 2, source: 'network' });
    expect(loan2).toMatchObject({ data: [{ id: 'lt-quota' }], version: 2, source: 'cache' });
    expect(loanFetcher).toHaveBeenCalledTimes(1);
  });

  describe('15-second version-check cooldown', () => {
    it('skips GET /api/sync/versions within 15s (<15_000ms) and checks again after >=15_000ms', async () => {
      let nowMs = 1_700_000_000_000;
      vi.spyOn(Date, 'now').mockImplementation(() => nowMs);

      let serverVersion = 1;
      const fetchMock = vi.fn(async () =>
        makeJsonResponse({
          versions: { anggota: serverVersion },
          updatedAt: { anggota: '2026-12-12T00:00:00Z' },
        })
      );
      vi.stubGlobal('fetch', fetchMock);

      const fetcher = vi
        .fn()
        .mockResolvedValueOnce([{ id: 'm1', nama: 'V1' }])
        .mockResolvedValueOnce([{ id: 'm1', nama: 'V2' }]);

      // Cold load at t = 0
      const cold = await loadSyncedMasterData({ tableName: 'anggota', fetcher });
      expect(cold).toMatchObject({ data: [{ id: 'm1', nama: 'V1' }], version: 1, source: 'network' });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetcher).toHaveBeenCalledTimes(1);

      // Even if server bumped to v2, within +14_999 ms cooldown returns cache with 0 /api/sync/versions calls
      serverVersion = 2;
      nowMs += VERSION_CHECK_COOLDOWN_MS - 1;
      const withinCooldown = await loadSyncedMasterData({ tableName: 'anggota', fetcher });
      expect(withinCooldown).toMatchObject({
        data: [{ id: 'm1', nama: 'V1' }],
        version: 1,
        source: 'cache',
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetcher).toHaveBeenCalledTimes(1);

      // At exactly +15_000 ms elapsed from initial check, cooldown expires -> checks server & fetches v2
      nowMs += 1;
      const afterCooldown = await loadSyncedMasterData({ tableName: 'anggota', fetcher });
      expect(afterCooldown).toMatchObject({
        data: [{ id: 'm1', nama: 'V2' }],
        version: 2,
        source: 'network',
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(fetcher).toHaveBeenCalledTimes(2);
    });

    it('bypasses cooldown on forceRefresh: true and checks /api/sync/versions + fetcher', async () => {
      let nowMs = 1_700_000_100_000;
      vi.spyOn(Date, 'now').mockImplementation(() => nowMs);

      const fetchMock = vi.fn(async () =>
        makeJsonResponse({ versions: { anggota: 1 }, updatedAt: {} })
      );
      vi.stubGlobal('fetch', fetchMock);

      const fetcher = vi
        .fn()
        .mockResolvedValueOnce([{ id: 'm1', nama: 'Initial' }])
        .mockResolvedValueOnce([{ id: 'm1', nama: 'Forced' }]);

      await loadSyncedMasterData({ tableName: 'anggota', fetcher });
      expect(fetchMock).toHaveBeenCalledTimes(1);

      nowMs += 2_000; // only 2s later
      const forced = await loadSyncedMasterData({
        tableName: 'anggota',
        fetcher,
        forceRefresh: true,
      });
      expect(forced).toMatchObject({
        data: [{ id: 'm1', nama: 'Forced' }],
        version: 1,
        source: 'network',
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(fetcher).toHaveBeenCalledTimes(2);
    });

    it('resets cooldown selectively on invalidateMasterCache and globally on clearAllMasterSyncCache', async () => {
      let nowMs = 1_700_000_200_000;
      vi.spyOn(Date, 'now').mockImplementation(() => nowMs);

      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('anggota')) {
          return makeJsonResponse({ versions: { anggota: 1 }, updatedAt: {} });
        }
        return makeJsonResponse({ versions: { deposit_types: 1 }, updatedAt: {} });
      });
      vi.stubGlobal('fetch', fetchMock);

      const anggotaFetcher = vi
        .fn()
        .mockResolvedValueOnce(['A1'])
        .mockResolvedValueOnce(['A2'])
        .mockResolvedValueOnce(['A3']);
      const depositFetcher = vi
        .fn()
        .mockResolvedValueOnce(['D1'])
        .mockResolvedValueOnce(['D2']);

      await loadSyncedMasterData({ tableName: 'anggota', fetcher: anggotaFetcher });
      await loadSyncedMasterData({ tableName: 'deposit_types', fetcher: depositFetcher });
      expect(fetchMock).toHaveBeenCalledTimes(2);

      // Invalidate ONLY 'anggota' within 5s
      nowMs += 5_000;
      await invalidateMasterCache('anggota');

      // 'anggota' cooldown is reset -> hits /api/sync/versions + fetcher
      const aAfterInv = await loadSyncedMasterData({ tableName: 'anggota', fetcher: anggotaFetcher });
      expect(aAfterInv).toMatchObject({ data: ['A2'], source: 'network' });
      expect(fetchMock).toHaveBeenCalledTimes(3);

      // 'deposit_types' cooldown is STILL active -> 0 /api/sync/versions calls
      const dStillWarm = await loadSyncedMasterData({
        tableName: 'deposit_types',
        fetcher: depositFetcher,
      });
      expect(dStillWarm).toMatchObject({ data: ['D1'], source: 'cache' });
      expect(fetchMock).toHaveBeenCalledTimes(3);

      // clearAllMasterSyncCache resets cooldown for ALL tables
      nowMs += 1_000;
      await clearAllMasterSyncCache();

      const aAfterClear = await loadSyncedMasterData({ tableName: 'anggota', fetcher: anggotaFetcher });
      const dAfterClear = await loadSyncedMasterData({
        tableName: 'deposit_types',
        fetcher: depositFetcher,
      });
      expect(aAfterClear).toMatchObject({ data: ['A3'], source: 'network' });
      expect(dAfterClear).toMatchObject({ data: ['D2'], source: 'network' });
      expect(fetchMock).toHaveBeenCalledTimes(5);
    });

    it('isolates cooldown per tableName (anggota cooldown does not block deposit_types)', async () => {
      let nowMs = 1_700_000_300_000;
      vi.spyOn(Date, 'now').mockImplementation(() => nowMs);

      const fetchMock = vi.fn(async () =>
        makeJsonResponse({
          versions: { anggota: 1, deposit_types: 1 },
          updatedAt: {},
        })
      );
      vi.stubGlobal('fetch', fetchMock);

      const anggotaFetcher = vi.fn().mockResolvedValue(['A1']);
      const depositFetcher = vi.fn().mockResolvedValue(['D1']);

      await loadSyncedMasterData({ tableName: 'anggota', fetcher: anggotaFetcher });
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // 3s later: anggota hits cooldown, deposit_types still performs its initial version check
      nowMs += 3_000;
      const aHit = await loadSyncedMasterData({ tableName: 'anggota', fetcher: anggotaFetcher });
      expect(aHit.source).toBe('cache');
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const dCold = await loadSyncedMasterData({
        tableName: 'deposit_types',
        fetcher: depositFetcher,
      });
      expect(dCold.source).toBe('network');
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('falls back to network if local cache entry is missing during cooldown', async () => {
      const nowMs = 1_700_000_400_000;
      vi.spyOn(Date, 'now').mockImplementation(() => nowMs);

      const fetchMock = vi.fn(async () =>
        makeJsonResponse({ versions: { anggota: 3 }, updatedAt: {} })
      );
      vi.stubGlobal('fetch', fetchMock);

      // Mark cooldown active even though cache is empty
      markMasterVersionChecked('anggota');
      expect(await getCachedMasterWithinCooldown('anggota')).toBeNull();

      const fetcher = vi.fn().mockResolvedValue([{ id: 'm-recovered' }]);
      const res = await loadSyncedMasterData({ tableName: 'anggota', fetcher });

      expect(res).toMatchObject({
        data: [{ id: 'm-recovered' }],
        version: 3,
        source: 'network',
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetcher).toHaveBeenCalledTimes(1);
    });
  });

  describe("'products' sync, patchCachedMasterData, and legacy localStorage cleanup", () => {
    it("supports cold/warm sync for 'products' both solo and combined with 'anggota'", async () => {
      let nowMs = 1_700_001_000_000;
      vi.spyOn(Date, 'now').mockImplementation(() => nowMs);

      const mockIdb = createMockIndexedDB();
      vi.stubGlobal('indexedDB', mockIdb.idbFactory);

      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('anggota%2Cproducts')) {
          return makeJsonResponse({
            versions: { anggota: 2, products: 4 },
            updatedAt: {
              anggota: '2026-12-12T00:00:00Z',
              products: '2026-12-12T00:05:00Z',
            },
          });
        }
        return makeJsonResponse({
          versions: { products: 4 },
          updatedAt: { products: '2026-12-12T00:05:00Z' },
        });
      });
      vi.stubGlobal('fetch', fetchMock);

      const combined = await getServerSyncVersions(['products', 'anggota']);
      expect(combined?.versions).toEqual({ anggota: 2, products: 4 });
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/sync/versions?tables=anggota%2Cproducts',
        expect.objectContaining({
          method: 'GET',
          credentials: 'include',
          cache: 'no-store',
        })
      );

      const productsV4 = [{ id: 'p1', sku: 'SKU-1', stock: 12 }];
      const fetcher = vi.fn().mockResolvedValue(productsV4);

      const cold = await loadSyncedMasterData({
        tableName: 'products',
        fetcher,
        prefetchedVersions: combined,
      });
      expect(cold).toMatchObject({
        data: productsV4,
        version: 4,
        source: 'network',
      });
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(mockIdb.backingStore.get('products')).toMatchObject({
        tableName: 'products',
        version: 4,
        data: productsV4,
      });

      // Warm solo hit within cooldown -> 0 network version calls, 0 fetcher calls
      const warmCooldown = await loadSyncedMasterData({ tableName: 'products', fetcher });
      expect(warmCooldown).toMatchObject({
        data: productsV4,
        version: 4,
        source: 'cache',
      });
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // Solo check after cooldown -> hits /api/sync/versions?tables=products, still 0 fetcher calls
      nowMs += VERSION_CHECK_COOLDOWN_MS + 1;
      const warmAfterCooldown = await loadSyncedMasterData({ tableName: 'products', fetcher });
      expect(warmAfterCooldown).toMatchObject({
        data: productsV4,
        version: 4,
        source: 'cache',
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(fetchMock).toHaveBeenLastCalledWith(
        '/api/sync/versions?tables=products',
        expect.objectContaining({ method: 'GET' })
      );
      expect(fetcher).toHaveBeenCalledTimes(1);
    });

    it('patchCachedMasterData preserves version and cooldown when overrideVersion is omitted or 0 (IDB + memory fallback)', async () => {
      let nowMs = 1_700_002_000_000;
      vi.spyOn(Date, 'now').mockImplementation(() => nowMs);

      const mockIdb = createMockIndexedDB();
      vi.stubGlobal('indexedDB', mockIdb.idbFactory);

      const fetchMock = vi.fn(async () =>
        makeJsonResponse({ versions: { products: 3 }, updatedAt: {} })
      );
      vi.stubGlobal('fetch', fetchMock);

      const initialProducts = [
        { id: 'p1', stock: 10 },
        { id: 'p2', stock: 5 },
      ];
      const fetcher = vi.fn().mockResolvedValue(initialProducts);

      await loadSyncedMasterData({ tableName: 'products', fetcher });
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // Advance 14s (still within 15s cooldown from initial load)
      nowMs += VERSION_CHECK_COOLDOWN_MS - 1_000;
      fetchMock.mockClear();

      // Patch locally without overrideVersion (e.g., POS checkout stock deduction)
      const patched = await patchCachedMasterData<typeof initialProducts>('products', (items) =>
        items.map((item) => (item.id === 'p1' ? { ...item, stock: item.stock - 2 } : item))
      );

      expect(patched).toMatchObject({
        data: [
          { id: 'p1', stock: 8 },
          { id: 'p2', stock: 5 },
        ],
        version: 3,
        source: 'cache',
      });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(mockIdb.backingStore.get('products')).toMatchObject({
        tableName: 'products',
        version: 3,
        data: [
          { id: 'p1', stock: 8 },
          { id: 'p2', stock: 5 },
        ],
      });

      // Passing overrideVersion=0 (fail-open) must also preserve existing valid version > 0
      const patchedWithZero = await patchCachedMasterData<typeof initialProducts>(
        'products',
        (items) => items.map((item) => (item.id === 'p2' ? { ...item, stock: 4 } : item)),
        0
      );
      expect(patchedWithZero?.version).toBe(3);

      // Advance 1,001ms -> 15,001ms since initial check, only 1,001ms since patch.
      // Because local patch did not refresh cooldown, version check runs now!
      nowMs += 1_001;
      const loaded = await loadSyncedMasterData({ tableName: 'products', fetcher });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(loaded).toMatchObject({
        data: [
          { id: 'p1', stock: 8 },
          { id: 'p2', stock: 4 },
        ],
        version: 3,
        source: 'cache',
      });

      // Also verify memory-only fallback path (e.g., IDB open blocked / QuotaExceeded)
      await clearAllMasterSyncCache();
      const brokenIdb = createMockIndexedDB({ failOnOpen: true });
      vi.stubGlobal('indexedDB', brokenIdb.idbFactory);
      const memFetcher = vi.fn().mockResolvedValue([{ id: 'pm1', stock: 7 }]);
      await loadSyncedMasterData({ tableName: 'products', fetcher: memFetcher });

      const memPatched = await patchCachedMasterData<Array<{ id: string; stock: number }>>(
        'products',
        (items) => items.map((item) => ({ ...item, stock: item.stock - 3 }))
      );
      expect(memPatched).toMatchObject({
        data: [{ id: 'pm1', stock: 4 }],
        version: 3,
        source: 'cache',
      });

      const memFresh = await getCachedMasterIfFresh<Array<{ id: string; stock: number }>>(
        'products',
        3
      );
      expect(memFresh).toMatchObject({
        data: [{ id: 'pm1', stock: 4 }],
        version: 3,
        source: 'cache',
      });
    });

    it('patchCachedMasterData updates version and refreshes cooldown when overrideVersion > 0', async () => {
      let nowMs = 1_700_003_000_000;
      vi.spyOn(Date, 'now').mockImplementation(() => nowMs);

      const mockIdb = createMockIndexedDB();
      vi.stubGlobal('indexedDB', mockIdb.idbFactory);

      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(makeJsonResponse({ versions: { products: 4 }, updatedAt: {} }))
        .mockResolvedValueOnce(makeJsonResponse({ versions: { products: 5 }, updatedAt: {} }));
      vi.stubGlobal('fetch', fetchMock);

      const fetcher = vi.fn().mockResolvedValue([{ id: 'p1', stock: 10 }]);
      await loadSyncedMasterData({ tableName: 'products', fetcher });

      // Cooldown expires
      nowMs += VERSION_CHECK_COOLDOWN_MS + 1;
      fetchMock.mockClear();
      fetcher.mockClear();

      // QuickAddProductModal passes server-confirmed sync_version = 5
      const patched = await patchCachedMasterData<Array<{ id: string; stock: number }>>(
        'products',
        (items) => [{ id: 'p2', stock: 25 }, ...items],
        5
      );
      expect(patched).toMatchObject({
        data: [
          { id: 'p2', stock: 25 },
          { id: 'p1', stock: 10 },
        ],
        version: 5,
        source: 'cache',
      });
      expect(mockIdb.backingStore.get('products')).toMatchObject({
        tableName: 'products',
        version: 5,
      });

      // Subsequent load within cooldown sees version 5 from cache with 0 network & 0 fetcher calls
      nowMs += 2_000;
      const hitWithinCooldown = await loadSyncedMasterData({ tableName: 'products', fetcher });
      expect(hitWithinCooldown).toMatchObject({
        data: [
          { id: 'p2', stock: 25 },
          { id: 'p1', stock: 10 },
        ],
        version: 5,
        source: 'cache',
      });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(fetcher).not.toHaveBeenCalled();

      // After cooldown expires and server reports v5, still 0 fetcher calls
      nowMs += VERSION_CHECK_COOLDOWN_MS + 1;
      const hitAfterCooldown = await loadSyncedMasterData({ tableName: 'products', fetcher });
      expect(hitAfterCooldown).toMatchObject({
        data: [
          { id: 'p2', stock: 25 },
          { id: 'p1', stock: 10 },
        ],
        version: 5,
        source: 'cache',
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetcher).not.toHaveBeenCalled();
    });

    it('patchCachedMasterData returns null cleanly without writing partial data when cache is absent', async () => {
      const mockIdb = createMockIndexedDB();
      vi.stubGlobal('indexedDB', mockIdb.idbFactory);

      const updater = vi.fn((items: Array<{ id: string }>) => items);
      const result = await patchCachedMasterData('products', updater);

      expect(result).toBeNull();
      expect(updater).not.toHaveBeenCalled();
      expect(mockIdb.spies.put).not.toHaveBeenCalled();
      expect(mockIdb.backingStore.has('products')).toBe(false);
    });

    it("cleans up legacy localStorage 'siskop_pos_catalog_cache_v1' on products init, invalidateMasterCache('products'), and clearAllMasterSyncCache", async () => {
      const removeItem = vi.fn();
      vi.stubGlobal('localStorage', { removeItem });
      vi.stubGlobal(
        'fetch',
        mockFetchJson({
          versions: { anggota: 1, products: 1 },
          updatedAt: {},
        })
      );

      expect(LEGACY_POS_CATALOG_CACHE_KEY).toBe('siskop_pos_catalog_cache_v1');

      // Non-products load does NOT remove legacy POS catalog key
      await loadSyncedMasterData({
        tableName: 'anggota',
        fetcher: vi.fn().mockResolvedValue(['A1']),
      });
      expect(removeItem).not.toHaveBeenCalled();

      // 1. Products cache initialization removes legacy key
      await loadSyncedMasterData({
        tableName: 'products',
        fetcher: vi.fn().mockResolvedValue(['P1']),
      });
      expect(removeItem).toHaveBeenCalledTimes(1);
      expect(removeItem).toHaveBeenLastCalledWith('siskop_pos_catalog_cache_v1');

      // Invalidate non-products does NOT remove legacy key
      await invalidateMasterCache('anggota');
      expect(removeItem).toHaveBeenCalledTimes(1);

      // 2. invalidateMasterCache('products') removes legacy key
      await invalidateMasterCache('products');
      expect(removeItem).toHaveBeenCalledTimes(2);
      expect(removeItem).toHaveBeenLastCalledWith('siskop_pos_catalog_cache_v1');

      // 3. clearAllMasterSyncCache() removes both legacy keys
      await clearAllMasterSyncCache();
      expect(removeItem).toHaveBeenCalledTimes(4);
      expect(
        removeItem.mock.calls.filter(([key]) => key === 'siskop_pos_catalog_cache_v1')
      ).toHaveLength(3);
      expect(removeItem).toHaveBeenCalledWith('simkop_savings_rate_tiers');
    });

    it('safely ignores errors if localStorage.removeItem throws during legacy cleanup', async () => {
      const removeItem = vi.fn(() => {
        throw new Error('SecurityError: storage disabled');
      });
      vi.stubGlobal('localStorage', { removeItem });
      vi.stubGlobal('fetch', mockFetchJson({ versions: { products: 1 }, updatedAt: {} }));

      await expect(
        loadSyncedMasterData({
          tableName: 'products',
          fetcher: vi.fn().mockResolvedValue(['P1']),
        })
      ).resolves.toMatchObject({ data: ['P1'], version: 1 });
      await expect(invalidateMasterCache('products')).resolves.toBeUndefined();
      await expect(clearAllMasterSyncCache()).resolves.toBeUndefined();

      expect(removeItem).toHaveBeenCalledTimes(4);
      expect(removeItem).toHaveBeenCalledWith('siskop_pos_catalog_cache_v1');
      expect(removeItem).toHaveBeenCalledWith('simkop_savings_rate_tiers');
    });
  });

  describe("'savings_rate_tiers' sync and legacy localStorage cleanup", () => {
    it("supports cold/warm sync and version bump revalidation for 'savings_rate_tiers'", async () => {
      let nowMs = 1_700_004_000_000;
      vi.spyOn(Date, 'now').mockImplementation(() => nowMs);

      const mockIdb = createMockIndexedDB();
      vi.stubGlobal('indexedDB', mockIdb.idbFactory);

      let serverVersion = 1;
      const fetchMock = vi.fn(async () =>
        makeJsonResponse({
          versions: { savings_rate_tiers: serverVersion },
          updatedAt: { savings_rate_tiers: '2026-12-12T01:00:00Z' },
        })
      );
      vi.stubGlobal('fetch', fetchMock);

      const tiersV1 = [{ id: 'tier-1', deposit_type_code: 'WAJIB', amount: 50000 }];
      const tiersV2 = [{ id: 'tier-1', deposit_type_code: 'WAJIB', amount: 75000 }];
      const fetcher = vi.fn().mockResolvedValueOnce(tiersV1).mockResolvedValueOnce(tiersV2);

      const cold = await loadSyncedMasterData({
        tableName: 'savings_rate_tiers',
        fetcher,
      });
      expect(cold).toMatchObject({ data: tiersV1, version: 1, source: 'network' });
      expect(mockIdb.backingStore.get('savings_rate_tiers')).toMatchObject({
        tableName: 'savings_rate_tiers',
        version: 1,
        data: tiersV1,
      });

      const warm = await loadSyncedMasterData({
        tableName: 'savings_rate_tiers',
        fetcher,
      });
      expect(warm).toMatchObject({ data: tiersV1, version: 1, source: 'cache' });
      expect(fetcher).toHaveBeenCalledTimes(1);

      serverVersion = 2;
      nowMs += VERSION_CHECK_COOLDOWN_MS + 1;
      const bumped = await loadSyncedMasterData({
        tableName: 'savings_rate_tiers',
        fetcher,
      });
      expect(bumped).toMatchObject({ data: tiersV2, version: 2, source: 'network' });
      expect(fetcher).toHaveBeenCalledTimes(2);
    });

    it("cleans up legacy localStorage 'simkop_savings_rate_tiers' on loadSyncedMasterData('savings_rate_tiers') and not when loading 'anggota'", async () => {
      const removeItem = vi.fn();
      vi.stubGlobal('localStorage', { removeItem });
      vi.stubGlobal(
        'fetch',
        mockFetchJson({
          versions: { anggota: 1, savings_rate_tiers: 1 },
          updatedAt: {},
        })
      );

      expect(LEGACY_SAVINGS_RATE_TIERS_CACHE_KEY).toBe('simkop_savings_rate_tiers');

      await loadSyncedMasterData({
        tableName: 'anggota',
        fetcher: vi.fn().mockResolvedValue(['A1']),
      });
      expect(removeItem).not.toHaveBeenCalled();

      await loadSyncedMasterData({
        tableName: 'savings_rate_tiers',
        fetcher: vi.fn().mockResolvedValue(['T1']),
      });
      expect(removeItem).toHaveBeenCalledTimes(1);
      expect(removeItem).toHaveBeenLastCalledWith('simkop_savings_rate_tiers');
    });

    it("cleans up legacy localStorage 'simkop_savings_rate_tiers' on invalidateMasterCache('savings_rate_tiers') and clearAllMasterSyncCache()", async () => {
      const removeItem = vi.fn();
      vi.stubGlobal('localStorage', { removeItem });

      await invalidateMasterCache('anggota');
      expect(removeItem).not.toHaveBeenCalled();

      await invalidateMasterCache('savings_rate_tiers');
      expect(removeItem).toHaveBeenCalledTimes(1);
      expect(removeItem).toHaveBeenLastCalledWith('simkop_savings_rate_tiers');

      await clearAllMasterSyncCache();
      expect(removeItem).toHaveBeenCalledTimes(3);
      expect(removeItem).toHaveBeenCalledWith('siskop_pos_catalog_cache_v1');
      expect(removeItem).toHaveBeenCalledWith('simkop_savings_rate_tiers');
    });

    it("safely ignores errors if localStorage.removeItem throws during 'savings_rate_tiers' legacy cleanup", async () => {
      const removeItem = vi.fn(() => {
        throw new Error('SecurityError: storage disabled');
      });
      vi.stubGlobal('localStorage', { removeItem });
      vi.stubGlobal(
        'fetch',
        mockFetchJson({ versions: { savings_rate_tiers: 1 }, updatedAt: {} })
      );

      await expect(
        loadSyncedMasterData({
          tableName: 'savings_rate_tiers',
          fetcher: vi.fn().mockResolvedValue(['T1']),
        })
      ).resolves.toMatchObject({ data: ['T1'], version: 1 });
      await expect(invalidateMasterCache('savings_rate_tiers')).resolves.toBeUndefined();
      await expect(clearAllMasterSyncCache()).resolves.toBeUndefined();

      expect(removeItem).toHaveBeenCalledTimes(4);
      expect(removeItem).toHaveBeenCalledWith('simkop_savings_rate_tiers');
      expect(removeItem).toHaveBeenCalledWith('siskop_pos_catalog_cache_v1');
    });
  });

  describe("member_deposits table sync & in-place patching", () => {
    it("loads and caches 'member_deposits' and patches balance & monthly_summary_json in place without triggering a network fetch", async () => {
      const { idbFactory, backingStore } = createMockIndexedDB();
      vi.stubGlobal('indexedDB', idbFactory);
      const fetchMock = mockFetchJson({
        versions: { member_deposits: 3 },
        updatedAt: { member_deposits: '2026-12-13T00:00:00Z' },
      });
      vi.stubGlobal('fetch', fetchMock);

      const initialSummaryJson = JSON.stringify({
        '2026-03': { in: 150000, out: 0, end_bal: 150000, paid: true, refs: ['BATCH-1'] },
      });
      const updatedSummaryJson = JSON.stringify({
        '2026-03': {
          in: 150000,
          out: 50000,
          end_bal: 100000,
          paid: true,
          refs: ['BATCH-1', 'POS2603-0001'],
        },
      });

      const initialAccounts = [
        {
          id: 'md-1',
          member_id: 'm-1',
          deposit_type_code: 'BELANJA',
          balance: 150000,
          monthly_summary_json: initialSummaryJson,
        },
      ];
      const fetcher = vi.fn().mockResolvedValue(initialAccounts);

      const loaded = await loadSyncedMasterData({
        tableName: 'member_deposits',
        fetcher,
      });
      expect(loaded).toMatchObject({ data: initialAccounts, version: 3, source: 'network' });
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      fetchMock.mockClear();
      fetcher.mockClear();

      const patched = await patchCachedMasterData<typeof initialAccounts>(
        'member_deposits',
        (accounts) =>
          accounts.map((acc) =>
            acc.id === 'md-1'
              ? { ...acc, balance: 100000, monthly_summary_json: updatedSummaryJson }
              : acc
          )
      );
      expect(patched).not.toBeNull();
      expect(patched?.data[0].balance).toBe(100000);
      expect(patched?.data[0].monthly_summary_json).toBe(updatedSummaryJson);
      expect(patched?.version).toBe(3);
      expect(patched?.source).toBe('cache');
      expect(fetchMock).not.toHaveBeenCalled();
      expect(fetcher).not.toHaveBeenCalled();

      expect(backingStore.get('member_deposits')).toMatchObject({
        tableName: 'member_deposits',
        version: 3,
        data: [
          {
            id: 'md-1',
            member_id: 'm-1',
            deposit_type_code: 'BELANJA',
            balance: 100000,
            monthly_summary_json: updatedSummaryJson,
          },
        ],
      });

      const cached = await loadSyncedMasterData({
        tableName: 'member_deposits',
        fetcher,
      });
      expect(cached.source).toBe('cache');
      expect(cached.version).toBe(3);
      expect(cached.data[0].balance).toBe(100000);
      expect(cached.data[0].monthly_summary_json).toBe(updatedSummaryJson);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(fetcher).not.toHaveBeenCalled();
    });
  });

  describe("'active_loans' table sync, version bump refresh, and invalidation", () => {
    it("registers 'active_loans' as a valid SyncMasterTable with '/api/loans?scope=active' and extracts loan arrays", () => {
      const tableKey: SyncMasterTable = 'active_loans';
      expect(ACTIVE_LOANS_SYNC_ENDPOINT).toBe('/api/loans?scope=active');
      expect(MASTER_SYNC_TABLE_CONFIGS[tableKey]).toMatchObject({
        tableName: 'active_loans',
        endpoint: '/api/loans?scope=active',
      });
      expect(
        MASTER_SYNC_TABLE_CONFIGS.active_loans.extractArray({
          loans: [{ id: 'loan-1', status: 'active' }],
        })
      ).toEqual([{ id: 'loan-1', status: 'active' }]);
      expect(
        extractActiveLoansPayload({ data: [{ id: 'loan-2', status: 'active' }] })
      ).toEqual([{ id: 'loan-2', status: 'active' }]);
    });

    it("loads '/api/loans?scope=active', refreshes automatically when sync_versions.active_loans bumps, and clears cache on invalidateMasterCache('active_loans')", async () => {
      let nowMs = 1_700_005_000_000;
      vi.spyOn(Date, 'now').mockImplementation(() => nowMs);

      const { idbFactory, backingStore, spies } = createMockIndexedDB();
      vi.stubGlobal('indexedDB', idbFactory);

      let serverVersion = 1;
      const v1Loans = [
        { id: 'loan-1', member_id: 'm-1', remaining_principal: 10_000_000, status: 'active' },
      ];
      const v2Loans = [
        { id: 'loan-1', member_id: 'm-1', remaining_principal: 9_000_000, status: 'active' },
      ];
      const v2FreshAfterInvalidate = [
        { id: 'loan-1', member_id: 'm-1', remaining_principal: 8_000_000, status: 'active' },
      ];

      let activeLoansPayload = v1Loans;
      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/sync/versions')) {
          return makeJsonResponse({
            versions: { active_loans: serverVersion },
            updatedAt: { active_loans: '2026-12-14T00:00:00Z' },
          });
        }
        if (url === ACTIVE_LOANS_SYNC_ENDPOINT) {
          return makeJsonResponse({ loans: activeLoansPayload });
        }
        return makeJsonResponse({ error: 'Unexpected URL' }, 404);
      });
      vi.stubGlobal('fetch', fetchMock);

      const fetcher = vi.fn(async () => {
        const res = await fetch(MASTER_SYNC_TABLE_CONFIGS.active_loans.endpoint, {
          method: 'GET',
        });
        const body = await res.json();
        return MASTER_SYNC_TABLE_CONFIGS.active_loans.extractArray(body);
      });

      // 1. Cold load -> checks sync_versions('active_loans') & fetches /api/loans?scope=active
      const cold = await loadSyncedMasterData({ tableName: 'active_loans', fetcher });
      expect(cold).toMatchObject({
        data: v1Loans,
        version: 1,
        source: 'network',
      });
      expect(fetchMock).toHaveBeenNthCalledWith(
        1,
        '/api/sync/versions?tables=active_loans',
        expect.objectContaining({ method: 'GET' })
      );
      expect(fetchMock).toHaveBeenNthCalledWith(
        2,
        '/api/loans?scope=active',
        expect.objectContaining({ method: 'GET' })
      );
      expect(backingStore.get('active_loans')).toMatchObject({
        tableName: 'active_loans',
        version: 1,
        data: v1Loans,
      });

      // 2. Warm hit within cooldown -> 0 extra network calls
      const warm = await loadSyncedMasterData({ tableName: 'active_loans', fetcher });
      expect(warm).toMatchObject({ data: v1Loans, version: 1, source: 'cache' });
      expect(fetcher).toHaveBeenCalledTimes(1);

      // 3. Server bumps sync_versions.active_loans -> after cooldown, auto-refreshes from /api/loans?scope=active
      serverVersion = 2;
      activeLoansPayload = v2Loans;
      nowMs += VERSION_CHECK_COOLDOWN_MS + 1;

      const refreshed = await loadSyncedMasterData({ tableName: 'active_loans', fetcher });
      expect(refreshed).toMatchObject({
        data: v2Loans,
        version: 2,
        source: 'network',
      });
      expect(fetcher).toHaveBeenCalledTimes(2);
      expect(backingStore.get('active_loans')).toMatchObject({
        tableName: 'active_loans',
        version: 2,
        data: v2Loans,
      });

      // 4. Explicit invalidateMasterCache('active_loans') removes IDB cache + cooldown even if <15s
      nowMs += 2_000;
      activeLoansPayload = v2FreshAfterInvalidate;
      await invalidateMasterCache('active_loans');
      expect(spies.delete).toHaveBeenCalledWith('active_loans');
      expect(backingStore.has('active_loans')).toBe(false);

      const afterInvalidate = await loadSyncedMasterData({ tableName: 'active_loans', fetcher });
      expect(afterInvalidate).toMatchObject({
        data: v2FreshAfterInvalidate,
        version: 2,
        source: 'network',
      });
      expect(fetcher).toHaveBeenCalledTimes(3);
    });
  });

  describe("'flexible_credits' table sync, in-place patching, and cache clearing", () => {
    it("registers 'flexible_credits' as a valid SyncMasterTable with '/api/flexible-credits?scope=active' and extracts credit arrays", () => {
      const tableKey: SyncMasterTable = 'flexible_credits';
      expect(ACTIVE_FLEXIBLE_CREDITS_SYNC_ENDPOINT).toBe('/api/flexible-credits?scope=active');
      expect(MASTER_SYNC_TABLE_CONFIGS[tableKey]).toMatchObject({
        tableName: 'flexible_credits',
        endpoint: '/api/flexible-credits?scope=active',
      });
      expect(
        MASTER_SYNC_TABLE_CONFIGS.flexible_credits.extractArray({
          credits: [{ id: 'fc-1', credit_type: 'BON_TOKO', remaining_balance: 150000 }],
        })
      ).toEqual([{ id: 'fc-1', credit_type: 'BON_TOKO', remaining_balance: 150000 }]);
      expect(
        extractFlexibleCreditsPayload({
          flexible_credits: [{ id: 'fc-2', credit_type: 'DANA_TALANGAN', remaining_balance: 500000 }],
        })
      ).toEqual([{ id: 'fc-2', credit_type: 'DANA_TALANGAN', remaining_balance: 500000 }]);
      expect(
        extractFlexibleCreditsPayload({
          data: [{ id: 'fc-3', credit_type: 'BAYAR_SENDIRI', remaining_balance: 2000000 }],
        })
      ).toEqual([{ id: 'fc-3', credit_type: 'BAYAR_SENDIRI', remaining_balance: 2000000 }]);
    });

    it("loads '/api/flexible-credits?scope=active', hits cache on matching version, patches in-place without fetch, and clears via clearAllMasterSyncCache()", async () => {
      let nowMs = 1_700_006_000_000;
      vi.spyOn(Date, 'now').mockImplementation(() => nowMs);

      const { idbFactory, backingStore, spies } = createMockIndexedDB();
      vi.stubGlobal('indexedDB', idbFactory);

      let serverVersion = 1;
      const v1Credits = [
        {
          id: 'fc-bon-1',
          member_id: 'm-1',
          credit_type: 'BON_TOKO',
          remaining_balance: 150000,
          due_date: '2026-12-20',
          status: 'ACTIVE',
        },
      ];
      const v2Credits = [
        {
          id: 'fc-bon-1',
          member_id: 'm-1',
          credit_type: 'BON_TOKO',
          remaining_balance: 275000,
          due_date: '2026-12-28',
          status: 'ACTIVE',
        },
      ];

      let activeCreditsPayload = v1Credits;
      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/sync/versions')) {
          return makeJsonResponse({
            versions: { flexible_credits: serverVersion },
            updatedAt: { flexible_credits: '2026-12-14T00:00:00Z' },
          });
        }
        if (url === ACTIVE_FLEXIBLE_CREDITS_SYNC_ENDPOINT) {
          return makeJsonResponse({ credits: activeCreditsPayload });
        }
        return makeJsonResponse({ error: 'Unexpected URL' }, 404);
      });
      vi.stubGlobal('fetch', fetchMock);

      const fetcher = vi.fn(async () => {
        const res = await fetch(MASTER_SYNC_TABLE_CONFIGS.flexible_credits.endpoint, {
          method: 'GET',
        });
        const body = await res.json();
        return MASTER_SYNC_TABLE_CONFIGS.flexible_credits.extractArray(body);
      });

      // 1. Cold load -> checks sync_versions('flexible_credits') & fetches /api/flexible-credits?scope=active
      const cold = await loadSyncedMasterData({ tableName: 'flexible_credits', fetcher });
      expect(cold).toMatchObject({
        data: v1Credits,
        version: 1,
        source: 'network',
      });
      expect(fetchMock).toHaveBeenNthCalledWith(
        1,
        '/api/sync/versions?tables=flexible_credits',
        expect.objectContaining({ method: 'GET' })
      );
      expect(fetchMock).toHaveBeenNthCalledWith(
        2,
        '/api/flexible-credits?scope=active',
        expect.objectContaining({ method: 'GET' })
      );
      expect(backingStore.get('flexible_credits')).toMatchObject({
        tableName: 'flexible_credits',
        version: 1,
        data: v1Credits,
      });

      // 2. Warm cache hit when sync_versions.flexible_credits matches -> 0 extra network/fetcher calls
      nowMs += VERSION_CHECK_COOLDOWN_MS + 1;
      fetchMock.mockClear();
      const warm = await loadSyncedMasterData({ tableName: 'flexible_credits', fetcher });
      expect(warm).toMatchObject({
        data: v1Credits,
        version: 1,
        source: 'cache',
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetcher).toHaveBeenCalledTimes(1);

      // 3. In-place POS patch via patchCachedMasterData('flexible_credits', ...) -> 0 fetch & 0 fetcher calls
      fetchMock.mockClear();
      fetcher.mockClear();
      const patched = await patchCachedMasterData<typeof v1Credits>(
        'flexible_credits',
        (items) =>
          items.map((item) =>
            item.id === 'fc-bon-1'
              ? { ...item, remaining_balance: 200000, due_date: '2026-12-25' }
              : item
          )
      );
      expect(patched).toMatchObject({
        data: [
          {
            id: 'fc-bon-1',
            member_id: 'm-1',
            credit_type: 'BON_TOKO',
            remaining_balance: 200000,
            due_date: '2026-12-25',
            status: 'ACTIVE',
          },
        ],
        version: 1,
        source: 'cache',
      });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(fetcher).not.toHaveBeenCalled();
      expect(backingStore.get('flexible_credits')).toMatchObject({
        tableName: 'flexible_credits',
        version: 1,
        data: [
          {
            id: 'fc-bon-1',
            remaining_balance: 200000,
            due_date: '2026-12-25',
          },
        ],
      });

      // 4. Subsequent load within cooldown serves patched cache with 0 network calls
      nowMs += 2_000;
      const afterPatchHit = await loadSyncedMasterData({ tableName: 'flexible_credits', fetcher });
      expect(afterPatchHit).toMatchObject({
        data: [{ id: 'fc-bon-1', remaining_balance: 200000, due_date: '2026-12-25' }],
        version: 1,
        source: 'cache',
      });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(fetcher).not.toHaveBeenCalled();

      // 5. Server version bump refreshes from network
      serverVersion = 2;
      activeCreditsPayload = v2Credits;
      nowMs += VERSION_CHECK_COOLDOWN_MS + 1;
      const afterBump = await loadSyncedMasterData({ tableName: 'flexible_credits', fetcher });
      expect(afterBump).toMatchObject({
        data: v2Credits,
        version: 2,
        source: 'network',
      });
      expect(fetcher).toHaveBeenCalledTimes(1);

      // 6. clearAllMasterSyncCache() purges 'flexible_credits' from IDB and cooldown
      await clearAllMasterSyncCache();
      expect(spies.clear).toHaveBeenCalled();
      expect(backingStore.has('flexible_credits')).toBe(false);
      expect(await getCachedMasterIfFresh('flexible_credits', 2)).toBeNull();
    });
  });

  describe('delta sync engine (loadOrDeltaSyncMasterData & patchCachedProductRows)', () => {
    interface TestProductRow {
      id: string;
      sku: string;
      name: string;
      stock: number;
      updated_at?: string | null;
    }

    function make100Products(baseUpdatedAt = '2026-12-10T00:00:00.000Z'): TestProductRow[] {
      return Array.from({ length: 100 }, (_, idx) => {
        const num = idx + 1;
        return {
          id: `prod-${num}`,
          sku: `SKU-${String(num).padStart(3, '0')}`,
          name: `Produk ${num}`,
          stock: 10 + num,
          updated_at: baseUpdatedAt,
        };
      });
    }

    it('cold load sets lastSyncedAt = serverMaxUpdatedAt and tags all rows D1_LIVE; warm cooldown returns 0 network calls and INDEXEDDB_CACHE', async () => {
      let nowMs = 1_700_010_000_000;
      vi.spyOn(Date, 'now').mockImplementation(() => nowMs);

      const { idbFactory, backingStore } = createMockIndexedDB();
      vi.stubGlobal('indexedDB', idbFactory);

      const fetchMock = vi.fn(async () =>
        makeJsonResponse({
          versions: { products: 7 },
          updatedAt: { products: '2099-12-31 23:59:59' },
        })
      );
      vi.stubGlobal('fetch', fetchMock);

      const fullItems = make100Products('2026-12-10T08:00:00.000Z');
      const fullFetcher = vi.fn().mockResolvedValue({
        items: fullItems,
        syncVersion: 7,
        serverMaxUpdatedAt: '2026-12-10T08:15:30.123Z',
      });
      const deltaFetcher = vi.fn();

      // 1. Cold load -> fullFetcher
      const cold = await loadOrDeltaSyncMasterData<TestProductRow>({
        tableName: 'products',
        fullFetcher,
        deltaFetcher,
      });

      expect(cold).toMatchObject({
        version: 7,
        source: 'network',
        syncMode: 'full',
        deltaCount: 100,
        lastSyncedAt: '2026-12-10T08:15:30.123Z',
      });
      expect(cold.data).toHaveLength(100);
      expect(getDataOrigin(cold.data)).toBe('D1_LIVE');
      for (const row of cold.data) {
        expect(getDataOrigin(row)).toBe('D1_LIVE');
      }
      expect(fullFetcher).toHaveBeenCalledTimes(1);
      expect(deltaFetcher).not.toHaveBeenCalled();
      expect(backingStore.get('products')).toMatchObject({
        tableName: 'products',
        version: 7,
        lastSyncedAt: '2026-12-10T08:15:30.123Z',
      });

      // 2. Warm cache within 15s cooldown -> 0 version checks, 0 delta calls, all rows INDEXEDDB_CACHE
      nowMs += 5_000;
      fetchMock.mockClear();
      fullFetcher.mockClear();

      const warm = await syncProductsDeltaCache<TestProductRow>({
        fullFetcher,
        deltaFetcher,
      });

      expect(warm).toMatchObject({
        version: 7,
        source: 'cache',
        syncMode: 'cache',
        deltaCount: 0,
        lastSyncedAt: '2026-12-10T08:15:30.123Z',
      });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(fullFetcher).not.toHaveBeenCalled();
      expect(deltaFetcher).not.toHaveBeenCalled();
      expect(getDataOrigin(warm.data)).toBe('INDEXEDDB_CACHE');
      for (const row of warm.data) {
        expect(getDataOrigin(row)).toBe('INDEXEDDB_CACHE');
      }
    });

    it('delta sync with 0 changed rows returns cache + INDEXEDDB_CACHE; delta sync with 2 of 100 changed rows merges cleanly with per-row DataOrigin tags', async () => {
      let nowMs = 1_700_020_000_000;
      vi.spyOn(Date, 'now').mockImplementation(() => nowMs);

      const { idbFactory, backingStore } = createMockIndexedDB();
      vi.stubGlobal('indexedDB', idbFactory);

      const fetchMock = vi.fn(async () =>
        makeJsonResponse({
          versions: { products: 5 },
          updatedAt: {},
        })
      );
      vi.stubGlobal('fetch', fetchMock);

      const initial100 = make100Products('2026-12-11T01:00:00.000Z');
      const fullFetcher = vi.fn().mockResolvedValue({
        items: initial100,
        syncVersion: 5,
        serverMaxUpdatedAt: '2026-12-11T01:00:00.000Z',
      });
      const deltaFetcher = vi.fn();

      await syncProductsDeltaCache<TestProductRow>({ fullFetcher, deltaFetcher });
      expect(fullFetcher).toHaveBeenCalledTimes(1);

      // Zero changed rows on forceDeltaCheck -> returns cache, all rows INDEXEDDB_CACHE
      deltaFetcher.mockResolvedValueOnce({
        items: [],
        delta: true,
        sync_version: 5,
        server_max_updated_at: '2026-12-11T01:00:00.000Z',
      });
      const zeroDelta = await syncProductsDeltaCache<TestProductRow>({
        fullFetcher,
        deltaFetcher,
        forceDeltaCheck: true,
      });

      expect(zeroDelta).toMatchObject({
        version: 5,
        source: 'cache',
        syncMode: 'delta',
        deltaCount: 0,
        lastSyncedAt: '2026-12-11T01:00:00.000Z',
      });
      expect(deltaFetcher).toHaveBeenCalledWith('2026-12-11T01:00:00.000Z');
      expect(getDataOrigin(zeroDelta.data)).toBe('INDEXEDDB_CACHE');
      expect(getDataOrigin(zeroDelta.data[0])).toBe('INDEXEDDB_CACHE');

      // Advance past cooldown & return 2 changed rows (1 update + 1 insert) out of 100
      nowMs += VERSION_CHECK_COOLDOWN_MS + 1;
      const updatedProd5: TestProductRow = {
        id: 'prod-5',
        sku: 'SKU-005',
        name: 'Produk 5 Edited',
        stock: 99,
        updated_at: '2026-12-11T02:15:00.000Z',
      };
      const newProd101: TestProductRow = {
        id: 'prod-101',
        sku: 'SKU-101',
        name: 'Produk 101 Baru',
        stock: 25,
        updated_at: '2026-12-11T02:16:00.500Z',
      };

      deltaFetcher.mockResolvedValueOnce({
        items: [updatedProd5, newProd101],
        delta: true,
        sync_version: 5,
        server_max_updated_at: '2026-12-11T02:16:00.500Z',
      });

      const deltaMerged = await syncProductsDeltaCache<TestProductRow>({
        fullFetcher,
        deltaFetcher,
      });

      expect(fullFetcher).toHaveBeenCalledTimes(1);
      expect(deltaMerged).toMatchObject({
        version: 5,
        source: 'network',
        syncMode: 'delta',
        deltaCount: 2,
        lastSyncedAt: '2026-12-11T02:16:00.500Z',
      });
      expect(deltaMerged.data).toHaveLength(101);
      expect(deltaMerged.data.find((r) => r.id === 'prod-5')).toEqual(updatedProd5);
      expect(deltaMerged.data.find((r) => r.id === 'prod-101')).toEqual(newProd101);

      // Exactly 99 untouched rows -> INDEXEDDB_CACHE; ONLY the 2 delta rows -> D1_LIVE
      let cacheTaggedCount = 0;
      let liveTaggedCount = 0;
      for (const row of deltaMerged.data) {
        const origin = getDataOrigin(row);
        if (row.id === 'prod-5' || row.id === 'prod-101') {
          expect(origin).toBe('D1_LIVE');
          liveTaggedCount += 1;
        } else {
          expect(origin).toBe('INDEXEDDB_CACHE');
          cacheTaggedCount += 1;
        }
      }
      expect(liveTaggedCount).toBe(2);
      expect(cacheTaggedCount).toBe(99);
      expect(backingStore.get('products')).toMatchObject({
        version: 5,
        lastSyncedAt: '2026-12-11T02:16:00.500Z',
      });
    });

    it('bypasses delta and performs full resync on structural version bump (serverVersion > cached.version or delta sync_version mismatch)', async () => {
      let nowMs = 1_700_030_000_000;
      vi.spyOn(Date, 'now').mockImplementation(() => nowMs);

      const { idbFactory } = createMockIndexedDB();
      vi.stubGlobal('indexedDB', idbFactory);

      let serverVersion = 1;
      const fetchMock = vi.fn(async () =>
        makeJsonResponse({
          versions: { products: serverVersion },
          updatedAt: {},
        })
      );
      vi.stubGlobal('fetch', fetchMock);

      const v1Items = [
        { id: 'p1', sku: 'SKU-1', name: 'A', stock: 5, updated_at: '2026-12-11T00:00:00.000Z' },
        { id: 'p2', sku: 'SKU-2', name: 'B', stock: 8, updated_at: '2026-12-11T00:00:00.000Z' },
      ];
      const v2Items = [
        { id: 'p1', sku: 'SKU-1', name: 'A', stock: 5, updated_at: '2026-12-11T00:00:00.000Z' },
      ];
      const v3Items = [
        { id: 'p1', sku: 'SKU-1', name: 'A Renamed', stock: 5, updated_at: '2026-12-11T03:00:00.000Z' },
      ];

      const fullFetcher = vi
        .fn()
        .mockResolvedValueOnce({
          items: v1Items,
          syncVersion: 1,
          serverMaxUpdatedAt: '2026-12-11T00:00:00.000Z',
        })
        .mockResolvedValueOnce({
          items: v2Items,
          syncVersion: 2,
          serverMaxUpdatedAt: '2026-12-11T01:00:00.000Z',
        })
        .mockResolvedValueOnce({
          items: v3Items,
          syncVersion: 3,
          serverMaxUpdatedAt: '2026-12-11T03:00:00.000Z',
        });
      const deltaFetcher = vi.fn().mockResolvedValueOnce({
        items: [],
        delta: true,
        sync_version: 3, // Concurrent structural bump detected mid-delta
        server_max_updated_at: '2026-12-11T03:00:00.000Z',
      });

      await syncProductsDeltaCache<TestProductRow>({ fullFetcher, deltaFetcher });

      // Structural version bump 1 -> 2 bypasses deltaFetcher completely
      serverVersion = 2;
      nowMs += VERSION_CHECK_COOLDOWN_MS + 1;
      const resynced = await syncProductsDeltaCache<TestProductRow>({
        fullFetcher,
        deltaFetcher,
      });

      expect(resynced).toMatchObject({
        version: 2,
        source: 'network',
        syncMode: 'full',
        lastSyncedAt: '2026-12-11T01:00:00.000Z',
      });
      expect(resynced.data).toEqual(v2Items);
      expect(getDataOrigin(resynced.data[0])).toBe('D1_LIVE');
      expect(deltaFetcher).not.toHaveBeenCalled();

      // Concurrent structural bump returned inside deltaRes.sync_version triggers full fallback
      nowMs += VERSION_CHECK_COOLDOWN_MS + 1;
      const concurrentResync = await syncProductsDeltaCache<TestProductRow>({
        fullFetcher,
        deltaFetcher,
      });
      expect(deltaFetcher).toHaveBeenCalledTimes(1);
      expect(fullFetcher).toHaveBeenCalledTimes(3);
      expect(concurrentResync).toMatchObject({
        version: 3,
        source: 'network',
        syncMode: 'full',
        data: v3Items,
      });
    });

    it('patchCachedProductRows, patchCachedProductStocks, removeCachedProductRows, and patchCachedMasterData preserve lastSyncedAt strictly', async () => {
      const { idbFactory, backingStore } = createMockIndexedDB();
      vi.stubGlobal('indexedDB', idbFactory);

      const initialAnchor = '2026-12-12T05:00:00.000Z';
      const fullFetcher = vi.fn().mockResolvedValue({
        items: [
          { id: 'p1', sku: 'SKU-1', name: 'Item 1', stock: 20, updated_at: '2026-12-12T04:00:00.000Z' },
          { id: 'p2', sku: 'SKU-2', name: 'Item 2', stock: 15, updated_at: initialAnchor },
        ],
        syncVersion: 4,
        serverMaxUpdatedAt: initialAnchor,
      });

      await syncProductsDeltaCache<TestProductRow>({
        fullFetcher,
        deltaFetcher: vi.fn(),
        prefetchedVersions: { versions: { products: 4 }, updatedAt: {} },
      });

      // 1. patchCachedProductRows updates 1 row -> D1_LIVE on patched, INDEXEDDB_CACHE on untouched, lastSyncedAt unchanged
      const patchedRowRes = await patchCachedProductRows<TestProductRow>([
        { id: 'p1', stock: 30, updated_at: '2026-12-12T09:00:00.000Z' },
      ]);
      expect(patchedRowRes).not.toBeNull();
      expect(patchedRowRes?.lastSyncedAt).toBe(initialAnchor);
      expect(patchedRowRes?.version).toBe(4);
      expect(getDataOrigin(patchedRowRes?.data)).toBe('INDEXEDDB_CACHE');
      expect(getDataOrigin(patchedRowRes?.data.find((p) => p.id === 'p1'))).toBe('D1_LIVE');
      expect(getDataOrigin(patchedRowRes?.data.find((p) => p.id === 'p2'))).toBe('INDEXEDDB_CACHE');
      expect(backingStore.get('products')).toMatchObject({
        version: 4,
        lastSyncedAt: initialAnchor,
      });

      // 2. patchCachedProductStocks deducts p2 by SKU -> D1_LIVE on p2, INDEXEDDB_CACHE on p1, lastSyncedAt unchanged
      const stockPatched = await patchCachedProductStocks<TestProductRow>([
        { barcode: 'SKU-2', qty: 4 },
      ]);
      expect(stockPatched?.data.find((p) => p.id === 'p2')?.stock).toBe(11);
      expect(stockPatched?.lastSyncedAt).toBe(initialAnchor);
      expect(getDataOrigin(stockPatched?.data.find((p) => p.id === 'p2'))).toBe('D1_LIVE');
      expect(getDataOrigin(stockPatched?.data.find((p) => p.id === 'p1'))).toBe('INDEXEDDB_CACHE');
      expect(backingStore.get('products')).toMatchObject({
        lastSyncedAt: initialAnchor,
      });

      // 3. patchCachedMasterData preserves existing lastSyncedAt
      const masterPatched = await patchCachedMasterData<TestProductRow[]>(
        'products',
        (items) => items.map((item) => (item.id === 'p1' ? { ...item, name: 'Item 1 Updated' } : item))
      );
      expect(masterPatched?.lastSyncedAt).toBe(initialAnchor);
      expect(backingStore.get('products')).toMatchObject({
        lastSyncedAt: initialAnchor,
      });

      // 4. removeCachedProductRows removes p1, updates version when overrideVersion provided, preserves lastSyncedAt
      const removed = await removeCachedProductRows<TestProductRow>(['p1'], {
        overrideVersion: 5,
      });
      expect(removed?.data.map((r) => r.id)).toEqual(['p2']);
      expect(removed?.version).toBe(5);
      expect(removed?.lastSyncedAt).toBe(initialAnchor);
      expect(getDataOrigin(removed?.data[0])).toBe('INDEXEDDB_CACHE');
      expect(backingStore.get('products')).toMatchObject({
        version: 5,
        lastSyncedAt: initialAnchor,
      });
    });
  });

  describe("'purchases' delta sync & in-place row patching", () => {
    interface TestPurchaseRow {
      id: string;
      invoice_number: string;
      purchase_date: string;
      total_amount: number;
      updated_at?: string | null;
    }

    it("registers 'purchases' in MASTER_SYNC_TABLE_CONFIGS, performs cold load with D1_LIVE & lastSyncedAt, and serves 15s cooldown hit with 0 network calls & INDEXEDDB_CACHE", async () => {
      const tableKey: SyncMasterTable = 'purchases';
      expect(MASTER_SYNC_TABLE_CONFIGS[tableKey]).toMatchObject({
        tableName: 'purchases',
        endpoint: '/api/products/stock-movements?mode=purchases',
      });
      expect(
        MASTER_SYNC_TABLE_CONFIGS.purchases.extractArray({
          purchases: [{ id: 'pur-1', invoice_number: 'PB2612-0001' }],
        })
      ).toEqual([{ id: 'pur-1', invoice_number: 'PB2612-0001' }]);
      expect(
        MASTER_SYNC_TABLE_CONFIGS.purchases.extractArray({
          items: [{ id: 'pur-2', invoice_number: 'PB2612-0002' }],
        })
      ).toEqual([{ id: 'pur-2', invoice_number: 'PB2612-0002' }]);

      let nowMs = 1_700_040_000_000;
      vi.spyOn(Date, 'now').mockImplementation(() => nowMs);

      const { idbFactory, backingStore } = createMockIndexedDB();
      vi.stubGlobal('indexedDB', idbFactory);

      const fetchMock = vi.fn(async () =>
        makeJsonResponse({
          versions: { purchases: 2 },
          updatedAt: { purchases: '2026-12-15T08:00:00.000Z' },
        })
      );
      vi.stubGlobal('fetch', fetchMock);

      const initialRows: TestPurchaseRow[] = [
        {
          id: 'pur-1',
          invoice_number: 'PB2612-0001',
          purchase_date: '2026-12-15',
          total_amount: 150000,
          updated_at: '2026-12-15T07:50:00.000Z',
        },
        {
          id: 'pur-2',
          invoice_number: 'PB2612-0002',
          purchase_date: '2026-12-15',
          total_amount: 250000,
          updated_at: '2026-12-15T08:00:00.000Z',
        },
      ];

      const fullFetcher = vi.fn().mockResolvedValue({
        items: initialRows,
        syncVersion: 2,
        serverMaxUpdatedAt: '2026-12-15T08:00:00.000Z',
      });
      const deltaFetcher = vi.fn();

      const cold = await syncPurchasesDeltaCache<TestPurchaseRow>({
        fullFetcher,
        deltaFetcher,
      });

      expect(cold).toMatchObject({
        version: 2,
        source: 'network',
        syncMode: 'full',
        deltaCount: 2,
        lastSyncedAt: '2026-12-15T08:00:00.000Z',
      });
      expect(getDataOrigin(cold.data)).toBe('D1_LIVE');
      for (const row of cold.data) {
        expect(getDataOrigin(row)).toBe('D1_LIVE');
      }
      expect(fullFetcher).toHaveBeenCalledTimes(1);
      expect(deltaFetcher).not.toHaveBeenCalled();

      const snapshot = await getCachedMasterSnapshot<TestPurchaseRow[]>('purchases');
      expect(snapshot).toMatchObject({
        tableName: 'purchases',
        version: 2,
        lastSyncedAt: '2026-12-15T08:00:00.000Z',
      });
      expect(backingStore.get('purchases')).toMatchObject({
        tableName: 'purchases',
        version: 2,
        lastSyncedAt: '2026-12-15T08:00:00.000Z',
      });

      // Within 15s cooldown -> 0 network calls, all rows INDEXEDDB_CACHE
      nowMs += 5_000;
      fetchMock.mockClear();
      fullFetcher.mockClear();

      const warm = await syncPurchasesDeltaCache<TestPurchaseRow>({
        fullFetcher,
        deltaFetcher,
      });

      expect(warm).toMatchObject({
        version: 2,
        source: 'cache',
        syncMode: 'cache',
        deltaCount: 0,
        lastSyncedAt: '2026-12-15T08:00:00.000Z',
      });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(fullFetcher).not.toHaveBeenCalled();
      expect(deltaFetcher).not.toHaveBeenCalled();
      expect(getDataOrigin(warm.data)).toBe('INDEXEDDB_CACHE');
      for (const row of warm.data) {
        expect(getDataOrigin(row)).toBe('INDEXEDDB_CACHE');
      }
    });

    it('handles 0-row delta as cache/INDEXEDDB_CACHE and merges changed/new purchase rows with D1_LIVE only on delta rows while advancing lastSyncedAt', async () => {
      let nowMs = 1_700_050_000_000;
      vi.spyOn(Date, 'now').mockImplementation(() => nowMs);

      const { idbFactory, backingStore } = createMockIndexedDB();
      vi.stubGlobal('indexedDB', idbFactory);

      const fetchMock = vi.fn(async () =>
        makeJsonResponse({
          versions: { purchases: 3 },
          updatedAt: {},
        })
      );
      vi.stubGlobal('fetch', fetchMock);

      const fullFetcher = vi.fn().mockResolvedValue({
        items: [
          {
            id: 'pur-1',
            invoice_number: 'PB2612-0001',
            purchase_date: '2026-12-14',
            total_amount: 100000,
            updated_at: '2026-12-14T08:00:00.000Z',
          },
          {
            id: 'pur-2',
            invoice_number: 'PB2612-0002',
            purchase_date: '2026-12-14',
            total_amount: 200000,
            updated_at: '2026-12-14T09:00:00.000Z',
          },
          {
            id: 'pur-3',
            invoice_number: 'PB2612-0003',
            purchase_date: '2026-12-14',
            total_amount: 300000,
            updated_at: '2026-12-14T09:00:00.000Z',
          },
        ] as TestPurchaseRow[],
        syncVersion: 3,
        serverMaxUpdatedAt: '2026-12-14T09:00:00.000Z',
      });
      const deltaFetcher = vi.fn();

      await syncPurchasesDeltaCache<TestPurchaseRow>({ fullFetcher, deltaFetcher });
      expect(fullFetcher).toHaveBeenCalledTimes(1);

      // 0 changed rows -> cache, all INDEXEDDB_CACHE
      nowMs += VERSION_CHECK_COOLDOWN_MS + 1;
      deltaFetcher.mockResolvedValueOnce({
        items: [],
        delta: true,
        sync_version: 3,
        server_max_updated_at: '2026-12-14T09:00:00.000Z',
      });

      const zeroDelta = await syncPurchasesDeltaCache<TestPurchaseRow>({
        fullFetcher,
        deltaFetcher,
      });

      expect(zeroDelta).toMatchObject({
        version: 3,
        source: 'cache',
        syncMode: 'delta',
        deltaCount: 0,
        lastSyncedAt: '2026-12-14T09:00:00.000Z',
      });
      expect(deltaFetcher).toHaveBeenCalledWith('2026-12-14T09:00:00.000Z');
      expect(getDataOrigin(zeroDelta.data)).toBe('INDEXEDDB_CACHE');
      for (const row of zeroDelta.data) {
        expect(getDataOrigin(row)).toBe('INDEXEDDB_CACHE');
      }

      // 1 updated + 1 new purchase row -> merges by id, D1_LIVE only on delta rows, updates lastSyncedAt
      nowMs += VERSION_CHECK_COOLDOWN_MS + 1;
      const updatedPur2: TestPurchaseRow = {
        id: 'pur-2',
        invoice_number: 'PB2612-0002-REV',
        purchase_date: '2026-12-14',
        total_amount: 225000,
        updated_at: '2026-12-15T10:00:00.000Z',
      };
      const newPur4: TestPurchaseRow = {
        id: 'pur-4',
        invoice_number: 'PB2612-0004',
        purchase_date: '2026-12-15',
        total_amount: 450000,
        updated_at: '2026-12-15T10:15:00.000Z',
      };

      deltaFetcher.mockResolvedValueOnce({
        items: [updatedPur2, newPur4],
        delta: true,
        sync_version: 3,
        server_max_updated_at: '2026-12-15T10:15:00.000Z',
      });

      const mergedDelta = await syncPurchasesDeltaCache<TestPurchaseRow>({
        fullFetcher,
        deltaFetcher,
      });

      expect(fullFetcher).toHaveBeenCalledTimes(1);
      expect(mergedDelta).toMatchObject({
        version: 3,
        source: 'network',
        syncMode: 'delta',
        deltaCount: 2,
        lastSyncedAt: '2026-12-15T10:15:00.000Z',
      });
      expect(mergedDelta.data).toHaveLength(4);
      expect(getDataOrigin(mergedDelta.data.find((r) => r.id === 'pur-1'))).toBe('INDEXEDDB_CACHE');
      expect(getDataOrigin(mergedDelta.data.find((r) => r.id === 'pur-3'))).toBe('INDEXEDDB_CACHE');
      expect(getDataOrigin(mergedDelta.data.find((r) => r.id === 'pur-2'))).toBe('D1_LIVE');
      expect(getDataOrigin(mergedDelta.data.find((r) => r.id === 'pur-4'))).toBe('D1_LIVE');
      expect(mergedDelta.data.find((r) => r.id === 'pur-2')?.total_amount).toBe(225000);
      expect(backingStore.get('purchases')).toMatchObject({
        version: 3,
        lastSyncedAt: '2026-12-15T10:15:00.000Z',
      });
    });

    it('patchCachedPurchaseRows prepends new purchase (D1_LIVE), updates existing row (D1_LIVE), keeps untouched rows INDEXEDDB_CACHE, and preserves lastSyncedAt verbatim', async () => {
      const { idbFactory, backingStore } = createMockIndexedDB();
      vi.stubGlobal('indexedDB', idbFactory);

      const anchorIso = '2026-12-15T06:00:00.000Z';
      const fullFetcher = vi.fn().mockResolvedValue({
        items: [
          {
            id: 'pur-1',
            invoice_number: 'PB2612-0001',
            purchase_date: '2026-12-15',
            total_amount: 100000,
            updated_at: '2026-12-15T05:00:00.000Z',
          },
          {
            id: 'pur-2',
            invoice_number: 'PB2612-0002',
            purchase_date: '2026-12-15',
            total_amount: 200000,
            updated_at: anchorIso,
          },
        ] as TestPurchaseRow[],
        syncVersion: 4,
        serverMaxUpdatedAt: anchorIso,
      });

      await syncPurchasesDeltaCache<TestPurchaseRow>({
        fullFetcher,
        deltaFetcher: vi.fn(),
        prefetchedVersions: { versions: { purchases: 4 }, updatedAt: {} },
      });

      const patched = await patchCachedPurchaseRows<TestPurchaseRow>([
        {
          id: 'pur-3',
          invoice_number: 'PB2612-0003',
          purchase_date: '2026-12-15',
          total_amount: 350000,
          updated_at: '2026-12-15T11:30:00.000Z',
        },
        {
          id: 'pur-1',
          total_amount: 125000,
          updated_at: '2026-12-15T11:31:00.000Z',
        },
      ]);

      expect(patched).not.toBeNull();
      expect(patched?.version).toBe(4);
      expect(patched?.lastSyncedAt).toBe(anchorIso);
      expect(patched?.data.map((r) => r.id)).toEqual(['pur-3', 'pur-1', 'pur-2']);
      expect(patched?.data.find((r) => r.id === 'pur-1')?.total_amount).toBe(125000);
      expect(getDataOrigin(patched?.data)).toBe('INDEXEDDB_CACHE');
      expect(getDataOrigin(patched?.data.find((r) => r.id === 'pur-3'))).toBe('D1_LIVE');
      expect(getDataOrigin(patched?.data.find((r) => r.id === 'pur-1'))).toBe('D1_LIVE');
      expect(getDataOrigin(patched?.data.find((r) => r.id === 'pur-2'))).toBe('INDEXEDDB_CACHE');
      expect(backingStore.get('purchases')).toMatchObject({
        version: 4,
        lastSyncedAt: anchorIso,
      });
    });
  });
});
