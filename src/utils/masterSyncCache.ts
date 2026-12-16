import { SESSION_REPLACED_CODE, SESSION_REPLACED_EVENT } from '../lib/apiClient';
import { markDataOrigin, setSourceOrigin } from './dataOrigin';

export const MASTER_SYNC_DB_NAME = 'siskop_master_cache_v1';
export const MASTER_SYNC_DB_VERSION = 1;
export const MASTER_SYNC_STORE_NAME = 'master_tables';
export const VERSION_CHECK_COOLDOWN_MS = 15_000;
export const LEGACY_POS_CATALOG_CACHE_KEY = 'siskop_pos_catalog_cache_v1';
export const LEGACY_SAVINGS_RATE_TIERS_CACHE_KEY = 'simkop_savings_rate_tiers';

export type SyncMasterTable =
  | 'anggota'
  | 'deposit_types'
  | 'loan_types'
  | 'products'
  | 'savings_rate_tiers'
  | 'active_loans'
  | 'member_deposits'
  | 'flexible_credits';

export const ACTIVE_LOANS_SYNC_ENDPOINT = '/api/loans?scope=active';
export const ACTIVE_FLEXIBLE_CREDITS_SYNC_ENDPOINT = '/api/flexible-credits?scope=active';

export interface MasterSyncTableConfig<T = unknown> {
  tableName: SyncMasterTable;
  endpoint: string;
  extractArray: (payload: unknown) => T[];
}

export function extractArrayPayload<T = unknown>(
  payload: unknown,
  preferredKeys: readonly string[] = []
): T[] {
  if (Array.isArray(payload)) {
    return payload as T[];
  }
  if (payload && typeof payload === 'object') {
    const record = payload as Record<string, unknown>;
    for (const key of preferredKeys) {
      if (Array.isArray(record[key])) {
        return record[key] as T[];
      }
    }
    if (Array.isArray(record.data)) {
      return record.data as T[];
    }
  }
  return [];
}

export function extractActiveLoansPayload<T = unknown>(payload: unknown): T[] {
  return extractArrayPayload<T>(payload, ['loans']);
}

export function extractFlexibleCreditsPayload<T = unknown>(payload: unknown): T[] {
  return extractArrayPayload<T>(payload, ['credits', 'flexible_credits']);
}

export const MASTER_SYNC_TABLE_CONFIGS: Record<SyncMasterTable, MasterSyncTableConfig> = {
  anggota: {
    tableName: 'anggota',
    endpoint: '/api/members',
    extractArray: (payload) => extractArrayPayload(payload, ['members', 'anggota']),
  },
  deposit_types: {
    tableName: 'deposit_types',
    endpoint: '/api/deposits/types',
    extractArray: (payload) => extractArrayPayload(payload, ['types', 'deposit_types']),
  },
  loan_types: {
    tableName: 'loan_types',
    endpoint: '/api/loans/products',
    extractArray: (payload) => extractArrayPayload(payload, ['products', 'loan_types']),
  },
  products: {
    tableName: 'products',
    endpoint: '/api/products',
    extractArray: (payload) => extractArrayPayload(payload, ['products']),
  },
  savings_rate_tiers: {
    tableName: 'savings_rate_tiers',
    endpoint: '/api/deposits/rates',
    extractArray: (payload) => extractArrayPayload(payload, ['tiers']),
  },
  active_loans: {
    tableName: 'active_loans',
    endpoint: ACTIVE_LOANS_SYNC_ENDPOINT,
    extractArray: extractActiveLoansPayload,
  },
  member_deposits: {
    tableName: 'member_deposits',
    endpoint: '/api/deposits?view=accounts&scope=active',
    extractArray: (payload) => extractArrayPayload(payload, ['accounts']),
  },
  flexible_credits: {
    tableName: 'flexible_credits',
    endpoint: ACTIVE_FLEXIBLE_CREDITS_SYNC_ENDPOINT,
    extractArray: extractFlexibleCreditsPayload,
  },
};

export interface SyncVersionsResponse {
  versions: Record<string, number>;
  updatedAt: Record<string, string>;
}

export interface SyncMetadata {
  version: number;
  source: 'cache' | 'network';
  syncedAt: string;
}

export interface SyncedMasterLoadResult<T> extends SyncMetadata {
  data: T;
}

export interface LoadSyncedMasterOptions<T> {
  tableName: SyncMasterTable;
  fetcher: () => Promise<T>;
  forceRefresh?: boolean;
  prefetchedVersions?: SyncVersionsResponse | null;
}

interface MasterCacheEntry<T> {
  tableName: SyncMasterTable;
  version: number;
  data: T;
  syncedAt: string;
}

interface InFlightVersionEntry {
  tables: ReadonlySet<SyncMasterTable>;
  promise: Promise<SyncVersionsResponse | null>;
}

const memoryFallbackCache = new Map<SyncMasterTable, MasterCacheEntry<unknown>>();
const failedIdbTables = new Set<SyncMasterTable>();
const inFlightVersionRequests = new Map<string, InFlightVersionEntry>();
const lastVersionCheckedAt = new Map<SyncMasterTable, number>();

let cachedIdbFactory: IDBFactory | null = null;
let cachedOpenPromise: Promise<IDBDatabase | null> | null = null;

function isValidSyncVersion(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function normalizeRequestedTables(tables: SyncMasterTable[]): SyncMasterTable[] {
  return Array.from(new Set(tables)).sort();
}

const LEGACY_TABLE_STORAGE_KEYS: Partial<Record<SyncMasterTable, string>> = {
  products: LEGACY_POS_CATALOG_CACHE_KEY,
  savings_rate_tiers: LEGACY_SAVINGS_RATE_TIERS_CACHE_KEY,
};

function removeLegacyStorageKey(storageKey: string): void {
  try {
    if (typeof localStorage !== 'undefined' && typeof localStorage.removeItem === 'function') {
      localStorage.removeItem(storageKey);
    }
  } catch {
    // Ignore storage access errors in restricted/SSR contexts
  }
}

function cleanupLegacyTableStorage(tableName: SyncMasterTable): void {
  const legacyKey = LEGACY_TABLE_STORAGE_KEYS[tableName];
  if (legacyKey) {
    removeLegacyStorageKey(legacyKey);
  }
}

function openMasterSyncDatabase(): Promise<IDBDatabase | null> {
  const idb = typeof globalThis !== 'undefined' ? globalThis.indexedDB : undefined;
  if (!idb || typeof idb.open !== 'function') {
    return Promise.resolve(null);
  }

  if (cachedOpenPromise && cachedIdbFactory === idb) {
    return cachedOpenPromise;
  }

  const openPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const request = idb.open(MASTER_SYNC_DB_NAME, MASTER_SYNC_DB_VERSION);
      if (!request) {
        resolve(null);
        return;
      }

      let settled = false;
      const finish = (db: IDBDatabase | null) => {
        if (settled) return;
        settled = true;
        resolve(db);
      };

      request.onupgradeneeded = () => {
        try {
          const db = request.result;
          if (!db) return;
          const hasStore =
            db.objectStoreNames && typeof db.objectStoreNames.contains === 'function'
              ? db.objectStoreNames.contains(MASTER_SYNC_STORE_NAME)
              : false;
          if (!hasStore && typeof db.createObjectStore === 'function') {
            db.createObjectStore(MASTER_SYNC_STORE_NAME, { keyPath: 'tableName' });
          }
        } catch {
          // Ignore upgrade errors; memory fallback remains operational
        }
      };

      request.onsuccess = () => {
        const db = request.result ?? null;
        if (db) {
          try {
            db.onversionchange = () => {
              if (cachedOpenPromise === trackedPromise) {
                cachedOpenPromise = null;
                cachedIdbFactory = null;
              }
              try {
                if (typeof db.close === 'function') {
                  db.close();
                }
              } catch {
                // Ignore close errors
              }
            };
            db.onclose = () => {
              if (cachedOpenPromise === trackedPromise) {
                cachedOpenPromise = null;
                cachedIdbFactory = null;
              }
            };
          } catch {
            // Ignore handler assignment errors on minimal mocks
          }
        }
        finish(db);
      };

      request.onerror = () => finish(null);
      request.onblocked = () => finish(null);
    } catch {
      resolve(null);
    }
  });

  const trackedPromise = openPromise.then((db) => {
    if (!db && cachedOpenPromise === trackedPromise) {
      cachedOpenPromise = null;
      cachedIdbFactory = null;
    }
    return db;
  });

  cachedIdbFactory = idb;
  cachedOpenPromise = trackedPromise;
  return trackedPromise;
}

async function runStoreOperation<TResult>(
  mode: IDBTransactionMode,
  exec: (store: IDBObjectStore) => IDBRequest<TResult> | undefined
): Promise<{ ok: true; result: TResult } | { ok: false }> {
  const db = await openMasterSyncDatabase();
  if (!db) {
    return { ok: false };
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = (outcome: { ok: true; result: TResult } | { ok: false }) => {
      if (settled) return;
      settled = true;
      resolve(outcome);
    };

    try {
      if (
        db.objectStoreNames &&
        typeof db.objectStoreNames.contains === 'function' &&
        !db.objectStoreNames.contains(MASTER_SYNC_STORE_NAME)
      ) {
        finish({ ok: false });
        return;
      }

      const tx = db.transaction(MASTER_SYNC_STORE_NAME, mode);
      const store = tx.objectStore(MASTER_SYNC_STORE_NAME);
      const request = exec(store);
      if (!request) {
        finish({ ok: false });
        return;
      }

      request.onsuccess = () => {
        finish({ ok: true, result: request.result });
      };
      request.onerror = () => {
        finish({ ok: false });
      };

      try {
        tx.onerror = () => finish({ ok: false });
        tx.onabort = () => finish({ ok: false });
      } catch {
        // Ignore if mock transaction does not allow property assignment
      }
    } catch {
      cachedOpenPromise = null;
      cachedIdbFactory = null;
      finish({ ok: false });
    }
  });
}

async function readCacheEntry<T>(tableName: SyncMasterTable): Promise<MasterCacheEntry<T> | null> {
  const idbOutcome = await runStoreOperation<MasterCacheEntry<T> | undefined>('readonly', (store) =>
    store.get(tableName)
  );

  if (idbOutcome.ok) {
    const entry = idbOutcome.result;
    if (entry && typeof entry === 'object' && 'data' in entry && entry.data !== undefined) {
      memoryFallbackCache.set(tableName, entry);
      failedIdbTables.delete(tableName);
      return entry;
    }

    if (!failedIdbTables.has(tableName)) {
      return null;
    }
  }

  const fallback = memoryFallbackCache.get(tableName);
  return fallback ? (fallback as MasterCacheEntry<T>) : null;
}

async function writeCacheEntry<T>(entry: MasterCacheEntry<T>): Promise<void> {
  memoryFallbackCache.set(entry.tableName, entry);

  try {
    const idbOutcome = await runStoreOperation('readwrite', (store) => store.put(entry));
    if (idbOutcome.ok) {
      failedIdbTables.delete(entry.tableName);
    } else {
      failedIdbTables.add(entry.tableName);
    }
  } catch {
    failedIdbTables.add(entry.tableName);
  }
}

/**
 * Fetches current dirty-flag versions from `/api/sync/versions` using `fetch` directly
 * (never `apiFetch`) so unit tests mocking `apiFetch` with `mockResolvedValueOnce` are untouched.
 * Deduplicates concurrent identical or subset requests and fails open (`null`) on any error.
 */
export async function getServerSyncVersions(
  tables: SyncMasterTable[]
): Promise<SyncVersionsResponse | null> {
  const normalized = normalizeRequestedTables(tables);
  if (normalized.length === 0) {
    return { versions: {}, updatedAt: {} };
  }

  const canonicalKey = normalized.join(',');
  const existingExact = inFlightVersionRequests.get(canonicalKey);
  if (existingExact) {
    return existingExact.promise;
  }

  for (const entry of inFlightVersionRequests.values()) {
    if (normalized.every((table) => entry.tables.has(table))) {
      return entry.promise;
    }
  }

  const requestPromise = (async (): Promise<SyncVersionsResponse | null> => {
    try {
      if (typeof globalThis.fetch !== 'function') {
        return null;
      }

      const response = await globalThis.fetch(
        `/api/sync/versions?tables=${encodeURIComponent(canonicalKey)}`,
        {
          method: 'GET',
          credentials: 'include',
          cache: 'no-store',
        }
      );

      if (!response) {
        return null;
      }

      if (response.status === 401) {
        try {
          if (typeof response.json === 'function') {
            const errorBody = (await response.json()) as {
              code?: unknown;
              error?: unknown;
              message?: unknown;
            } | null;
            if (
              errorBody &&
              typeof errorBody === 'object' &&
              typeof errorBody.code === 'string' &&
              errorBody.code.trim() === SESSION_REPLACED_CODE &&
              typeof window !== 'undefined' &&
              typeof window.dispatchEvent === 'function'
            ) {
              const message =
                typeof errorBody.error === 'string' && errorBody.error.trim()
                  ? errorBody.error
                  : typeof errorBody.message === 'string' && errorBody.message.trim()
                    ? errorBody.message
                    : 'Sesi Anda telah digantikan oleh login baru di perangkat lain.';
              window.dispatchEvent(
                new CustomEvent(SESSION_REPLACED_EVENT, {
                  detail: { message },
                })
              );
            }
          }
        } catch {
          // Ignore malformed 401 payload and fail open
        }
        return null;
      }

      if (!response.ok || typeof response.json !== 'function') {
        return null;
      }

      const parsed = (await response.json()) as Partial<SyncVersionsResponse> | null;
      if (
        !parsed ||
        typeof parsed !== 'object' ||
        !parsed.versions ||
        typeof parsed.versions !== 'object' ||
        Array.isArray(parsed.versions)
      ) {
        return null;
      }

      const versions: Record<string, number> = {};
      for (const [key, value] of Object.entries(parsed.versions)) {
        if (isValidSyncVersion(value)) {
          versions[key] = value;
        }
      }

      const updatedAt: Record<string, string> = {};
      if (
        parsed.updatedAt &&
        typeof parsed.updatedAt === 'object' &&
        !Array.isArray(parsed.updatedAt)
      ) {
        for (const [key, value] of Object.entries(parsed.updatedAt)) {
          if (typeof value === 'string') {
            updatedAt[key] = value;
          }
        }
      }

      return { versions, updatedAt };
    } catch {
      return null;
    }
  })().finally(() => {
    const activeEntry = inFlightVersionRequests.get(canonicalKey);
    if (activeEntry?.promise === requestPromise) {
      inFlightVersionRequests.delete(canonicalKey);
    }
  });

  inFlightVersionRequests.set(canonicalKey, {
    tables: new Set(normalized),
    promise: requestPromise,
  });

  return requestPromise;
}

/**
 * Records that `tableName` has just verified or refreshed its server sync version.
 */
export function markMasterVersionChecked(tableName: SyncMasterTable): void {
  lastVersionCheckedAt.set(tableName, Date.now());
}

/**
 * Returns cached master table data immediately if `tableName` was verified within
 * `VERSION_CHECK_COOLDOWN_MS` and a valid local cache entry exists.
 */
export async function getCachedMasterWithinCooldown<T>(
  tableName: SyncMasterTable
): Promise<SyncedMasterLoadResult<T> | null> {
  const lastChecked = lastVersionCheckedAt.get(tableName);
  if (lastChecked === undefined) {
    return null;
  }

  const elapsed = Date.now() - lastChecked;
  if (elapsed < 0 || elapsed >= VERSION_CHECK_COOLDOWN_MS) {
    return null;
  }

  const cached = await readCacheEntry<T>(tableName);
  if (cached && cached.data !== undefined && isValidSyncVersion(cached.version)) {
    markDataOrigin(cached.data, 'INDEXEDDB_CACHE', { deep: true });
    setSourceOrigin(tableName, 'INDEXEDDB_CACHE');
    return {
      data: cached.data,
      version: cached.version,
      source: 'cache',
      syncedAt: cached.syncedAt,
    };
  }

  return null;
}

/**
 * Returns a cached master entry only if its stored version strictly matches `serverVersion`.
 * Useful for filtered read-only consumers (e.g., active loan types) to reuse full-table cache.
 */
export async function getCachedMasterIfFresh<T>(
  tableName: SyncMasterTable,
  serverVersion: number
): Promise<SyncedMasterLoadResult<T> | null> {
  if (!isValidSyncVersion(serverVersion)) {
    return null;
  }

  const cached = await readCacheEntry<T>(tableName);
  if (cached && cached.version === serverVersion && cached.data !== undefined) {
    markDataOrigin(cached.data, 'INDEXEDDB_CACHE', { deep: true });
    setSourceOrigin(tableName, 'INDEXEDDB_CACHE');
    return {
      data: cached.data,
      version: cached.version,
      source: 'cache',
      syncedAt: cached.syncedAt,
    };
  }

  return null;
}

/**
 * Loads master table data using dirty-flag version verification against IndexedDB/memory cache.
 * Fails open to `fetcher()` whenever server versions are unavailable.
 */
export async function loadSyncedMasterData<T>(
  options: LoadSyncedMasterOptions<T>
): Promise<SyncedMasterLoadResult<T>> {
  cleanupLegacyTableStorage(options.tableName);

  const prefetchedVersion = options.prefetchedVersions?.versions?.[options.tableName];
  const hasPrefetchedVersion = isValidSyncVersion(prefetchedVersion);

  if (!options.forceRefresh && !hasPrefetchedVersion) {
    const cooldownHit = await getCachedMasterWithinCooldown<T>(options.tableName);
    if (cooldownHit) {
      return cooldownHit;
    }
  }

  let serverVersion: number | undefined = hasPrefetchedVersion ? prefetchedVersion : undefined;

  if (serverVersion === undefined) {
    const response = await getServerSyncVersions([options.tableName]);
    const fetchedVersion = response?.versions?.[options.tableName];
    if (isValidSyncVersion(fetchedVersion)) {
      serverVersion = fetchedVersion;
    }
  }

  if (!isValidSyncVersion(serverVersion)) {
    const data = await options.fetcher();
    markDataOrigin(data, 'D1_LIVE', { deep: true });
    setSourceOrigin(options.tableName, 'D1_LIVE');
    return {
      data,
      version: 0,
      source: 'network',
      syncedAt: new Date().toISOString(),
    };
  }

  if (!options.forceRefresh) {
    const cached = await readCacheEntry<T>(options.tableName);
    if (cached && cached.version === serverVersion && cached.data !== undefined) {
      markMasterVersionChecked(options.tableName);
      markDataOrigin(cached.data, 'INDEXEDDB_CACHE', { deep: true });
      setSourceOrigin(options.tableName, 'INDEXEDDB_CACHE');
      return {
        data: cached.data,
        version: cached.version,
        source: 'cache',
        syncedAt: cached.syncedAt,
      };
    }
  }

  const data = await options.fetcher();
  const syncedAt = new Date().toISOString();
  await writeCacheEntry({
    tableName: options.tableName,
    version: serverVersion,
    data,
    syncedAt,
  });
  markMasterVersionChecked(options.tableName);
  markDataOrigin(data, 'D1_LIVE', { deep: true });
  setSourceOrigin(options.tableName, 'D1_LIVE');

  return {
    data,
    version: serverVersion,
    source: 'network',
    syncedAt,
  };
}

/**
 * Patches an existing cached master table entry in place (IndexedDB + memory fallback)
 * without triggering a network fetch. Returns `null` if no cached entry exists yet.
 */
export async function patchCachedMasterData<T>(
  tableName: SyncMasterTable,
  updater: (currentData: T) => T,
  overrideVersion?: number
): Promise<SyncedMasterLoadResult<T> | null> {
  const existing = await readCacheEntry<T>(tableName);
  if (!existing || existing.data === undefined) {
    return null;
  }

  const nextData = updater(existing.data);
  const nextVersion =
    isValidSyncVersion(overrideVersion) && (overrideVersion > 0 || existing.version === 0)
      ? overrideVersion
      : existing.version;
  const syncedAt = new Date().toISOString();

  await writeCacheEntry({
    tableName,
    version: nextVersion,
    data: nextData,
    syncedAt,
  });

  if (isValidSyncVersion(overrideVersion) && overrideVersion > 0) {
    markMasterVersionChecked(tableName);
  }

  markDataOrigin(nextData, 'INDEXEDDB_CACHE', { deep: true });
  setSourceOrigin(tableName, 'INDEXEDDB_CACHE');

  return {
    data: nextData,
    version: nextVersion,
    source: 'cache',
    syncedAt,
  };
}

/**
 * Removes a single master table entry from both in-memory fallback and IndexedDB.
 */
export async function invalidateMasterCache(tableName: SyncMasterTable): Promise<void> {
  cleanupLegacyTableStorage(tableName);

  memoryFallbackCache.delete(tableName);
  failedIdbTables.delete(tableName);
  lastVersionCheckedAt.delete(tableName);

  try {
    await runStoreOperation('readwrite', (store) => store.delete(tableName));
  } catch {
    // Non-throwing invalidation
  }
}

/**
 * Purges all cached master tables (PII protection on logout, session expiry, or account switch).
 */
export async function clearAllMasterSyncCache(): Promise<void> {
  removeLegacyStorageKey(LEGACY_POS_CATALOG_CACHE_KEY);
  removeLegacyStorageKey(LEGACY_SAVINGS_RATE_TIERS_CACHE_KEY);
  memoryFallbackCache.clear();
  failedIdbTables.clear();
  inFlightVersionRequests.clear();
  lastVersionCheckedAt.clear();

  try {
    await runStoreOperation('readwrite', (store) => store.clear());
  } catch {
    // Non-throwing purge
  } finally {
    cachedOpenPromise = null;
    cachedIdbFactory = null;
  }
}
