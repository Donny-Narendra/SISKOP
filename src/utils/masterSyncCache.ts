import { SESSION_REPLACED_CODE, SESSION_REPLACED_EVENT } from '../lib/apiClient';
import { markDataOrigin, setSourceOrigin } from './dataOrigin';
import { clearAllRetailReportCache } from './retailReportCache';
import { clearAllFinancialReportCache } from './financialReportCache';
import { clearAllClosingArchiveCache } from './closingArchiveCache';
import { clearDashboardSummaryCache } from '../services/dashboardService';

const registeredCacheClearers = new Set<() => void>();

export function registerMasterSyncCacheClearer(clearer: () => void): void {
  registeredCacheClearers.add(clearer);
}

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
  | 'purchases'
  | 'purchase_returns'
  | 'suppliers'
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
  purchases: {
    tableName: 'purchases',
    endpoint: '/api/products/stock-movements?mode=purchases',
    extractArray: (payload) => extractArrayPayload(payload, ['purchases', 'items']),
  },
  purchase_returns: {
    tableName: 'purchase_returns',
    endpoint: '/api/purchase-returns',
    extractArray: (payload) => extractArrayPayload(payload, ['returns', 'items']),
  },
  suppliers: {
    tableName: 'suppliers',
    endpoint: '/api/suppliers',
    extractArray: (payload) => extractArrayPayload(payload, ['suppliers']),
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
  lastSyncedAt?: string;
  syncMode?: 'full' | 'delta' | 'cache';
  deltaCount?: number;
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

export interface DeltaSyncFullFetchResult<TItem> {
  items: TItem[];
  syncVersion?: number | null;
  serverMaxUpdatedAt?: string | null;
}

export interface DeltaSyncDeltaFetchResult<TItem> {
  items: TItem[];
  delta: true;
  sync_version?: number | null;
  server_max_updated_at?: string | null;
}

export interface LoadOrDeltaSyncMasterOptions<TItem> {
  tableName: SyncMasterTable;
  fullFetcher: () => Promise<DeltaSyncFullFetchResult<TItem>>;
  deltaFetcher: (updatedAfter: string) => Promise<DeltaSyncDeltaFetchResult<TItem>>;
  forceFullRefresh?: boolean;
  forceDeltaCheck?: boolean;
  prefetchedVersions?: SyncVersionsResponse | null;
}

export interface MasterCacheEntry<T> {
  tableName: SyncMasterTable;
  version: number;
  data: T;
  syncedAt: string;
  lastSyncedAt?: string;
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
      ...(cached.lastSyncedAt !== undefined ? { lastSyncedAt: cached.lastSyncedAt } : {}),
    };
  }

  return null;
}

/**
 * Reads the raw cached master entry (IndexedDB or memory fallback) without network calls.
 */
export async function getCachedMasterSnapshot<T>(
  tableName: SyncMasterTable
): Promise<MasterCacheEntry<T> | null> {
  return readCacheEntry<T>(tableName);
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
      ...(cached.lastSyncedAt !== undefined ? { lastSyncedAt: cached.lastSyncedAt } : {}),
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
    ...(existing.lastSyncedAt !== undefined ? { lastSyncedAt: existing.lastSyncedAt } : {}),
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
    ...(existing.lastSyncedAt !== undefined ? { lastSyncedAt: existing.lastSyncedAt } : {}),
  };
}

function computeMaxUpdatedAt(rows: ReadonlyArray<{ updated_at?: string | null }>): string | null {
  let maxTs: string | null = null;
  for (const row of rows) {
    const ts = typeof row?.updated_at === 'string' ? row.updated_at.trim() : '';
    if (ts && (!maxTs || ts > maxTs)) {
      maxTs = ts;
    }
  }
  return maxTs;
}

/**
 * Loads master rows using versioned IndexedDB cache + delta row synchronization (`updated_after`).
 * Preserves per-row WeakMap DataOrigin tags (`INDEXEDDB_CACHE` for untouched rows, `D1_LIVE` for changed rows).
 */
export async function loadOrDeltaSyncMasterData<
  TItem extends { id: string; updated_at?: string | null },
>(options: LoadOrDeltaSyncMasterOptions<TItem>): Promise<SyncedMasterLoadResult<TItem[]>> {
  cleanupLegacyTableStorage(options.tableName);

  const cached = await readCacheEntry<TItem[]>(options.tableName);
  const prefetchedVersion = options.prefetchedVersions?.versions?.[options.tableName];
  const hasPrefetchedVersion = isValidSyncVersion(prefetchedVersion);

  const lastChecked = lastVersionCheckedAt.get(options.tableName);
  const elapsed = lastChecked === undefined ? -1 : Date.now() - lastChecked;

  if (
    !options.forceFullRefresh &&
    !options.forceDeltaCheck &&
    lastChecked !== undefined &&
    elapsed >= 0 &&
    elapsed < VERSION_CHECK_COOLDOWN_MS &&
    cached &&
    Array.isArray(cached.data) &&
    isValidSyncVersion(cached.version) &&
    (!hasPrefetchedVersion || prefetchedVersion === cached.version)
  ) {
    markDataOrigin(cached.data, 'INDEXEDDB_CACHE', { deep: true });
    setSourceOrigin(options.tableName, 'INDEXEDDB_CACHE');
    return {
      data: cached.data,
      version: cached.version,
      source: 'cache',
      syncMode: 'cache',
      deltaCount: 0,
      lastSyncedAt: cached.lastSyncedAt,
      syncedAt: cached.syncedAt,
    };
  }

  let serverVersion: number | undefined = hasPrefetchedVersion ? prefetchedVersion : undefined;
  if (serverVersion === undefined) {
    const response = await getServerSyncVersions([options.tableName]);
    const fetchedVersion = response?.versions?.[options.tableName];
    if (isValidSyncVersion(fetchedVersion)) {
      serverVersion = fetchedVersion;
    }
  }

  const runFullSync = async (
    overrideServerVersion?: number
  ): Promise<SyncedMasterLoadResult<TItem[]>> => {
    const effectiveServerVersion = isValidSyncVersion(overrideServerVersion)
      ? overrideServerVersion
      : serverVersion;
    const fullRes = await options.fullFetcher();
    const items = Array.isArray(fullRes.items) ? fullRes.items : [];
    const syncedAt = new Date().toISOString();
    const resolvedVersion = isValidSyncVersion(effectiveServerVersion)
      ? effectiveServerVersion
      : isValidSyncVersion(fullRes.syncVersion)
        ? fullRes.syncVersion
        : 0;
    const lastSyncedAt =
      (typeof fullRes.serverMaxUpdatedAt === 'string' && fullRes.serverMaxUpdatedAt.trim()
        ? fullRes.serverMaxUpdatedAt.trim()
        : null) ||
      computeMaxUpdatedAt(items) ||
      syncedAt;

    if (resolvedVersion > 0) {
      await writeCacheEntry({
        tableName: options.tableName,
        version: resolvedVersion,
        data: items,
        lastSyncedAt,
        syncedAt,
      });
      markMasterVersionChecked(options.tableName);
    }

    markDataOrigin(items, 'D1_LIVE', { deep: true });
    setSourceOrigin(options.tableName, 'D1_LIVE');

    return {
      data: items,
      version: resolvedVersion,
      source: 'network',
      syncMode: 'full',
      deltaCount: items.length,
      lastSyncedAt,
      syncedAt,
    };
  };

  if (
    options.forceFullRefresh ||
    !cached ||
    !Array.isArray(cached.data) ||
    !cached.lastSyncedAt ||
    !isValidSyncVersion(serverVersion) ||
    serverVersion !== cached.version
  ) {
    return runFullSync();
  }

  const deltaRes = await options.deltaFetcher(cached.lastSyncedAt);
  if (isValidSyncVersion(deltaRes.sync_version) && deltaRes.sync_version !== cached.version) {
    return runFullSync(deltaRes.sync_version);
  }

  markMasterVersionChecked(options.tableName);

  const deltaItems = Array.isArray(deltaRes.items) ? deltaRes.items : [];
  if (deltaItems.length === 0) {
    markDataOrigin(cached.data, 'INDEXEDDB_CACHE', { deep: true });
    setSourceOrigin(options.tableName, 'INDEXEDDB_CACHE');
    return {
      data: cached.data,
      version: cached.version,
      source: 'cache',
      syncMode: 'delta',
      deltaCount: 0,
      lastSyncedAt: cached.lastSyncedAt,
      syncedAt: cached.syncedAt,
    };
  }

  const deltaById = new Map<string, TItem>();
  for (const item of deltaItems) {
    if (item && typeof item.id === 'string') {
      deltaById.set(item.id, item);
    }
  }

  const merged: TItem[] = [];
  const seenIds = new Set<string>();
  for (const existingItem of cached.data) {
    const deltaItem = deltaById.get(existingItem.id);
    if (deltaItem) {
      markDataOrigin(deltaItem, 'D1_LIVE', { deep: true });
      merged.push(deltaItem);
      seenIds.add(existingItem.id);
    } else {
      markDataOrigin(existingItem, 'INDEXEDDB_CACHE', { deep: true });
      merged.push(existingItem);
      seenIds.add(existingItem.id);
    }
  }
  for (const deltaItem of deltaById.values()) {
    if (!seenIds.has(deltaItem.id)) {
      markDataOrigin(deltaItem, 'D1_LIVE', { deep: true });
      merged.push(deltaItem);
      seenIds.add(deltaItem.id);
    }
  }

  markDataOrigin(merged, 'D1_LIVE', { deep: false });
  const syncedAt = new Date().toISOString();
  const nextLastSyncedAt =
    (typeof deltaRes.server_max_updated_at === 'string' && deltaRes.server_max_updated_at.trim()
      ? deltaRes.server_max_updated_at.trim()
      : null) ||
    computeMaxUpdatedAt(deltaItems) ||
    cached.lastSyncedAt;

  await writeCacheEntry({
    tableName: options.tableName,
    version: cached.version,
    data: merged,
    lastSyncedAt: nextLastSyncedAt,
    syncedAt,
  });
  setSourceOrigin(options.tableName, 'D1_LIVE');

  return {
    data: merged,
    version: cached.version,
    source: 'network',
    syncMode: 'delta',
    deltaCount: deltaItems.length,
    lastSyncedAt: nextLastSyncedAt,
    syncedAt,
  };
}

/**
 * Typed convenience wrapper around `loadOrDeltaSyncMasterData` for the shared `'products'` cache.
 */
export async function syncProductsDeltaCache<
  TItem extends { id: string; updated_at?: string | null },
>(
  options: Omit<LoadOrDeltaSyncMasterOptions<TItem>, 'tableName'>
): Promise<SyncedMasterLoadResult<TItem[]>> {
  return loadOrDeltaSyncMasterData<TItem>({
    ...options,
    tableName: 'products',
  });
}

/**
 * Typed convenience wrapper around `loadOrDeltaSyncMasterData` for the shared `'purchases'` cache.
 */
export async function syncPurchasesDeltaCache<
  TItem extends { id: string; updated_at?: string | null },
>(
  options: Omit<LoadOrDeltaSyncMasterOptions<TItem>, 'tableName'>
): Promise<SyncedMasterLoadResult<TItem[]>> {
  return loadOrDeltaSyncMasterData<TItem>({
    ...options,
    tableName: 'purchases',
  });
}

/**
 * Typed convenience wrapper around `loadOrDeltaSyncMasterData` for the shared `'purchase_returns'` cache.
 */
export async function loadSyncedPurchaseReturns<
  TItem extends { id: string; updated_at?: string | null },
>(
  options: Omit<LoadOrDeltaSyncMasterOptions<TItem>, 'tableName'>
): Promise<SyncedMasterLoadResult<TItem[]>> {
  return loadOrDeltaSyncMasterData<TItem>({
    ...options,
    tableName: 'purchase_returns',
  });
}

async function writePatchedDeltaEntry<TItem>(
  tableName: SyncMasterTable,
  existing: MasterCacheEntry<TItem[]>,
  nextData: TItem[],
  nextVersion: number,
  deltaCount: number,
  refreshCooldown: boolean
): Promise<SyncedMasterLoadResult<TItem[]>> {
  const syncedAt = new Date().toISOString();
  await writeCacheEntry({
    tableName,
    version: nextVersion,
    data: nextData,
    syncedAt,
    ...(existing.lastSyncedAt !== undefined ? { lastSyncedAt: existing.lastSyncedAt } : {}),
  });

  if (refreshCooldown) {
    markMasterVersionChecked(tableName);
  }

  setSourceOrigin(tableName, 'INDEXEDDB_CACHE');

  return {
    data: nextData,
    version: nextVersion,
    source: 'cache',
    syncMode: 'cache',
    deltaCount,
    syncedAt,
    ...(existing.lastSyncedAt !== undefined ? { lastSyncedAt: existing.lastSyncedAt } : {}),
  };
}

async function patchCachedDeltaRows<TItem extends { id: string }>(
  tableName: SyncMasterTable,
  updatedRows: Array<Partial<TItem> & { id: string }>,
  options?: { overrideVersion?: number; prependNew?: boolean }
): Promise<SyncedMasterLoadResult<TItem[]> | null> {
  if (!Array.isArray(updatedRows) || updatedRows.length === 0) {
    return null;
  }

  const existing = await readCacheEntry<TItem[]>(tableName);
  if (!existing || !Array.isArray(existing.data)) {
    return null;
  }

  const patchById = new Map<string, Partial<TItem> & { id: string }>();
  for (const row of updatedRows) {
    if (row && typeof row.id === 'string' && row.id) {
      const prev = patchById.get(row.id);
      patchById.set(row.id, prev ? { ...prev, ...row } : row);
    }
  }
  if (patchById.size === 0) {
    return null;
  }

  const seenIds = new Set<string>();
  const mergedExisting: TItem[] = [];
  for (const item of existing.data) {
    const patch = patchById.get(item.id);
    if (patch) {
      const nextItem = { ...item, ...patch } as TItem;
      markDataOrigin(nextItem, 'D1_LIVE', { deep: true });
      mergedExisting.push(nextItem);
      seenIds.add(item.id);
    } else {
      markDataOrigin(item, 'INDEXEDDB_CACHE', { deep: true });
      mergedExisting.push(item);
      seenIds.add(item.id);
    }
  }

  const insertedNew: TItem[] = [];
  for (const [id, patch] of patchById.entries()) {
    if (!seenIds.has(id)) {
      const newItem = { ...patch } as TItem;
      markDataOrigin(newItem, 'D1_LIVE', { deep: true });
      insertedNew.push(newItem);
      seenIds.add(id);
    }
  }

  const nextData = options?.prependNew
    ? [...insertedNew, ...mergedExisting]
    : [...mergedExisting, ...insertedNew];

  markDataOrigin(nextData, 'INDEXEDDB_CACHE', { deep: false });

  const overrideVersion = options?.overrideVersion;
  const hasOverride = isValidSyncVersion(overrideVersion) && overrideVersion > 0;
  const nextVersion = hasOverride ? overrideVersion : existing.version;

  return writePatchedDeltaEntry(
    tableName,
    existing,
    nextData,
    nextVersion,
    patchById.size,
    hasOverride
  );
}

/**
 * Patches or inserts specific product rows in the cached `'products'` entry in place
 * WITHOUT advancing `lastSyncedAt`. Marks untouched rows `INDEXEDDB_CACHE` and patched rows `D1_LIVE`.
 */
export async function patchCachedProductRows<TItem extends { id: string }>(
  updatedRows: Array<Partial<TItem> & { id: string }>,
  options?: { overrideVersion?: number; prependNew?: boolean }
): Promise<SyncedMasterLoadResult<TItem[]> | null> {
  return patchCachedDeltaRows('products', updatedRows, options);
}

/**
 * Patches or inserts specific purchase rows in the cached `'purchases'` entry in place
 * WITHOUT advancing `lastSyncedAt`. Marks untouched rows `INDEXEDDB_CACHE` and patched rows `D1_LIVE`.
 */
export async function patchCachedPurchaseRows<TItem extends { id: string }>(
  updatedRows: Array<Partial<TItem> & { id: string }>,
  options?: { overrideVersion?: number; prependNew?: boolean }
): Promise<SyncedMasterLoadResult<TItem[]> | null> {
  return patchCachedDeltaRows('purchases', updatedRows, {
    ...options,
    prependNew: options?.prependNew ?? true,
  });
}

/**
 * Patches or inserts specific purchase return rows in the cached `'purchase_returns'` entry in place
 * WITHOUT advancing `lastSyncedAt`. Marks untouched rows `INDEXEDDB_CACHE` and patched rows `D1_LIVE`.
 */
export async function patchCachedPurchaseReturnRows<TItem extends { id: string }>(
  updatedRows: Array<Partial<TItem> & { id: string }>,
  options?: { overrideVersion?: number; prependNew?: boolean }
): Promise<SyncedMasterLoadResult<TItem[]> | null> {
  return patchCachedDeltaRows('purchase_returns', updatedRows, {
    ...options,
    prependNew: options?.prependNew ?? true,
  });
}

/**
 * Applies POS checkout / parked-hold stock deductions directly in IndexedDB without advancing `lastSyncedAt`.
 */
export async function patchCachedProductStocks<
  TItem extends { id: string; sku?: string; stock: number },
>(
  deductItems: Array<{ id?: string; product_id?: string; barcode?: string; qty: number }>
): Promise<SyncedMasterLoadResult<TItem[]> | null> {
  if (!Array.isArray(deductItems) || deductItems.length === 0) {
    return null;
  }

  const existing = await readCacheEntry<TItem[]>('products');
  if (!existing || !Array.isArray(existing.data)) {
    return null;
  }

  let patchedCount = 0;
  const nextData = existing.data.map((prod) => {
    const matchedQty = deductItems.reduce((sum, item) => {
      const isMatch =
        item.product_id === prod.id ||
        item.id === prod.id ||
        (Boolean(item.barcode) && prod.sku === item.barcode);
      return isMatch ? sum + Number(item.qty || 0) : sum;
    }, 0);

    if (matchedQty <= 0) {
      markDataOrigin(prod, 'INDEXEDDB_CACHE', { deep: true });
      return prod;
    }

    patchedCount += 1;
    const updatedProd = {
      ...prod,
      stock: Math.max(0, Number(prod.stock ?? 0) - matchedQty),
    };
    markDataOrigin(updatedProd, 'D1_LIVE', { deep: true });
    return updatedProd;
  });

  markDataOrigin(nextData, 'INDEXEDDB_CACHE', { deep: false });

  return writePatchedDeltaEntry('products', existing, nextData, existing.version, patchedCount, false);
}

/**
 * Removes hard-deleted product IDs from cached `'products'` in place without advancing `lastSyncedAt`.
 * Updates stored version when `overrideVersion > 0` so the deleting client avoids unnecessary full resync.
 */
export async function removeCachedProductRows<TItem extends { id: string }>(
  ids: string[],
  options?: { overrideVersion?: number }
): Promise<SyncedMasterLoadResult<TItem[]> | null> {
  if (!Array.isArray(ids) || ids.length === 0) {
    return null;
  }

  const removeSet = new Set(ids.filter((id) => typeof id === 'string' && id.trim() !== ''));
  if (removeSet.size === 0) {
    return null;
  }

  const existing = await readCacheEntry<TItem[]>('products');
  if (!existing || !Array.isArray(existing.data)) {
    return null;
  }

  const nextData = existing.data.filter((item) => !removeSet.has(item.id));
  for (const item of nextData) {
    markDataOrigin(item, 'INDEXEDDB_CACHE', { deep: true });
  }
  markDataOrigin(nextData, 'INDEXEDDB_CACHE', { deep: false });

  const overrideVersion = options?.overrideVersion;
  const hasOverride = isValidSyncVersion(overrideVersion) && overrideVersion > 0;
  const nextVersion = hasOverride ? overrideVersion : existing.version;
  const removedCount = existing.data.length - nextData.length;

  return writePatchedDeltaEntry('products', existing, nextData, nextVersion, removedCount, hasOverride);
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

  await clearAllRetailReportCache().catch(() => {});
  await clearAllFinancialReportCache().catch(() => {});
  await clearAllClosingArchiveCache().catch(() => {});
  clearDashboardSummaryCache();
  for (const clearer of registeredCacheClearers) {
    try {
      clearer();
    } catch {
      // Non-throwing purge
    }
  }
}
