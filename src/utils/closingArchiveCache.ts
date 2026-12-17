import { markDataOrigin, type DataOrigin } from './dataOrigin';
import {
  computeLocalInventoryValuation,
  type ProductValuationInput,
} from './financialReportCache';

export const CLOSING_ARCHIVE_CACHE_DB_NAME = 'siskop_closing_archive_cache_v1';
export const CLOSING_ARCHIVE_CACHE_DB_VERSION = 1;
export const MONTHLY_ARCHIVE_STORE_NAME = 'monthly_archives';
export const YEAR_END_ARCHIVE_STORE_NAME = 'year_end_archives';
export const CLOSING_ARCHIVE_COOLDOWN_MS = 15_000;
export const MAX_CACHED_MONTHLY_ARCHIVES = 12;
export const MAX_CACHED_YEAR_END_ARCHIVES = 5;

export interface CachedMonthlyArchiveEntry<TMember = any> {
  cacheKey: string; // monthly:${year}-${month}
  fiscalYear: number;
  periodMonth: number;
  closingId: string | null;
  updatedAt: string;
  memberSummaries: TMember[];
  syncedAt: string;
  lastCheckedAt: number;
  lastAccessedAt: number;
}

export interface CachedYearEndArchiveEntry<TPreview = any, TAdjustment = any> {
  cacheKey: string; // yearend:${year}
  fiscalYear: number;
  stamp: string; // closing.executed_at|closing_date + adjCount + latestAdjAt
  preview: TPreview;
  adjustments: TAdjustment[];
  syncedAt: string;
  lastCheckedAt: number;
  lastAccessedAt: number;
}

export interface MonthlyArchiveLoadResult<TMember = any> {
  memberSummaries: TMember[];
  origin: DataOrigin;
  fromCache: boolean;
}

export interface YearEndArchiveLoadResult<TPreview = any, TAdjustment = any> {
  preview: TPreview;
  adjustments: TAdjustment[];
  origin: DataOrigin;
  fromCache: boolean;
}

const memoryMonthlyCache = new Map<string, CachedMonthlyArchiveEntry<any>>();
const memoryYearEndCache = new Map<string, CachedYearEndArchiveEntry<any, any>>();

let cachedIdbFactory: IDBFactory | null = null;
let cachedOpenPromise: Promise<IDBDatabase | null> | null = null;
let lastLruTs = 0;

function nextLruTs(): number {
  const now = Date.now();
  lastLruTs = now > lastLruTs ? now : lastLruTs + 1;
  return lastLruTs;
}

function clonePlain<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => clonePlain(v)) as unknown as T;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(value)) {
    out[k] = clonePlain((value as Record<string, unknown>)[k]);
  }
  return out as T;
}

export function buildMonthlyArchiveKey(year: number, month: number): string {
  return `monthly:${year}-${String(month).padStart(2, '0')}`;
}

export function buildYearEndArchiveKey(year: number): string {
  return `yearend:${year}`;
}

export function buildYearEndArchiveStamp(params: {
  closing?: {
    id?: string | null;
    status?: string | null;
    closing_date?: string | null;
    executed_at?: string | null;
    updated_at?: string | null;
    shu_accrued_payable?: number | null;
  } | null;
  adjustmentsCount?: number;
  latestAdjustmentAt?: string | null;
}): string {
  const c = params.closing;
  if (!c) return '';
  const ts = String(c.executed_at ?? c.updated_at ?? c.closing_date ?? '');
  const id = String(c.id ?? '');
  const status = String(c.status ?? '');
  const accrued = Math.round(Number(c.shu_accrued_payable ?? 0));
  const adjCount = Math.max(0, Math.trunc(Number(params.adjustmentsCount ?? 0)));
  const latestAdj = String(params.latestAdjustmentAt ?? '');
  return `${id}|${status}|${ts}|${accrued}|${adjCount}|${latestAdj}`;
}

/**
 * Merges local `products` cache inventory valuation into a MonthlyClosingSnapshot
 * while keeping 100% balance sheet parity (`totalAssets === totalPassiva`, Rp 0 diff).
 */
export function mergeLocalInventoryIntoMonthlySnapshot<TSnapshot extends Record<string, any>>(
  snapshot: TSnapshot,
  products: readonly ProductValuationInput[]
): TSnapshot {
  const valuation = computeLocalInventoryValuation(products);
  const next = clonePlain(snapshot) as Record<string, any>;
  const newInv = valuation.totalInventoryAssetValue;
  const oldInv = Math.round(Number(next.inventoryValuation) || 0);
  const delta = newInv - oldInv;

  next.inventoryValuation = newInv;
  next.totalAssets = Math.round(Number(next.totalAssets) || 0) + delta;
  next.initialCapitalAndReserves =
    Math.round(Number(next.initialCapitalAndReserves) || 0) + delta;
  next.totalEquity = Math.round(Number(next.totalEquity) || 0) + delta;
  next.totalPassiva = Math.round(Number(next.totalPassiva) || 0) + delta;

  return next as TSnapshot;
}

// ─── IndexedDB Layer ─────────────────────────────────────────────────────────

function openClosingArchiveDb(): Promise<IDBDatabase | null> {
  const idb = typeof globalThis !== 'undefined' ? globalThis.indexedDB : undefined;
  if (!idb || typeof idb.open !== 'function') return Promise.resolve(null);

  if (cachedOpenPromise && cachedIdbFactory === idb) {
    return cachedOpenPromise;
  }

  const openPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = idb.open(
        CLOSING_ARCHIVE_CACHE_DB_NAME,
        CLOSING_ARCHIVE_CACHE_DB_VERSION
      );
      if (!req) {
        resolve(null);
        return;
      }
      let settled = false;
      const finish = (db: IDBDatabase | null) => {
        if (settled) return;
        settled = true;
        resolve(db);
      };
      req.onupgradeneeded = () => {
        try {
          const db = req.result;
          if (!db || !db.objectStoreNames) return;
          if (!db.objectStoreNames.contains(MONTHLY_ARCHIVE_STORE_NAME)) {
            db.createObjectStore(MONTHLY_ARCHIVE_STORE_NAME, { keyPath: 'cacheKey' });
          }
          if (!db.objectStoreNames.contains(YEAR_END_ARCHIVE_STORE_NAME)) {
            db.createObjectStore(YEAR_END_ARCHIVE_STORE_NAME, { keyPath: 'cacheKey' });
          }
        } catch {
          // memory fallback
        }
      };
      req.onsuccess = () => {
        const db = req.result ?? null;
        if (db) {
          db.onversionchange = () => {
            try {
              db.close();
            } catch {
              // ignore
            }
            if (cachedOpenPromise === openPromise) cachedOpenPromise = null;
          };
        }
        finish(db);
      };
      req.onerror = () => {
        if (cachedOpenPromise === openPromise) cachedOpenPromise = null;
        finish(null);
      };
    } catch {
      resolve(null);
    }
  });

  cachedIdbFactory = idb;
  cachedOpenPromise = openPromise;
  return openPromise;
}

async function runStoreOp<T>(
  storeName: string,
  mode: IDBTransactionMode,
  exec: (store: IDBObjectStore) => IDBRequest<T>
): Promise<{ ok: boolean; value?: T }> {
  const db = await openClosingArchiveDb();
  if (!db) return { ok: false };
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, mode);
      const store = tx.objectStore(storeName);
      const req = exec(store);
      let settled = false;
      const finish = (r: { ok: boolean; value?: T }) => {
        if (settled) return;
        settled = true;
        resolve(r);
      };
      req.onsuccess = () => finish({ ok: true, value: req.result });
      req.onerror = () => finish({ ok: false });
      tx.onabort = () => finish({ ok: false });
    } catch {
      resolve({ ok: false });
    }
  });
}

async function pruneStoreLru(
  storeName: string,
  memMap: Map<string, { cacheKey: string; lastAccessedAt: number }>,
  maxEntries: number
): Promise<void> {
  if (memMap.size > maxEntries) {
    const sorted = Array.from(memMap.values()).sort(
      (a, b) => a.lastAccessedAt - b.lastAccessedAt
    );
    for (const victim of sorted.slice(0, sorted.length - maxEntries)) {
      memMap.delete(victim.cacheKey);
    }
  }
  const allRes = await runStoreOp<Array<{ cacheKey: string; lastAccessedAt?: number }>>(
    storeName,
    'readonly',
    (s) => s.getAll()
  );
  if (!allRes.ok || !Array.isArray(allRes.value) || allRes.value.length <= maxEntries) {
    return;
  }
  const sorted = [...allRes.value].sort(
    (a, b) => (a.lastAccessedAt ?? 0) - (b.lastAccessedAt ?? 0)
  );
  for (const victim of sorted.slice(0, sorted.length - maxEntries)) {
    if (victim?.cacheKey) {
      memMap.delete(victim.cacheKey);
      await runStoreOp(storeName, 'readwrite', (s) => s.delete(victim.cacheKey));
    }
  }
}

// ─── Monthly Archive Cache (TB-2) ────────────────────────────────────────────

export async function readCachedMonthlyArchive<TMember = any>(
  year: number,
  month: number
): Promise<CachedMonthlyArchiveEntry<TMember> | null> {
  const key = buildMonthlyArchiveKey(year, month);
  const mem = memoryMonthlyCache.get(key);
  if (mem) {
    mem.lastAccessedAt = nextLruTs();
    return clonePlain(mem) as CachedMonthlyArchiveEntry<TMember>;
  }
  const res = await runStoreOp<CachedMonthlyArchiveEntry<TMember> | undefined>(
    MONTHLY_ARCHIVE_STORE_NAME,
    'readonly',
    (s) => s.get(key)
  );
  if (!res.ok || !res.value) return null;
  const hydrated: CachedMonthlyArchiveEntry<TMember> = {
    ...clonePlain(res.value),
    lastAccessedAt: nextLruTs(),
  };
  memoryMonthlyCache.set(key, hydrated);
  return clonePlain(hydrated);
}

export async function writeCachedMonthlyArchive<TMember = any>(
  entry: Omit<CachedMonthlyArchiveEntry<TMember>, 'cacheKey' | 'lastAccessedAt'>
): Promise<void> {
  const record: CachedMonthlyArchiveEntry<TMember> = {
    ...clonePlain(entry),
    cacheKey: buildMonthlyArchiveKey(entry.fiscalYear, entry.periodMonth),
    lastAccessedAt: nextLruTs(),
  };
  memoryMonthlyCache.set(record.cacheKey, record);
  await runStoreOp(MONTHLY_ARCHIVE_STORE_NAME, 'readwrite', (s) => s.put(record));
  await pruneStoreLru(
    MONTHLY_ARCHIVE_STORE_NAME,
    memoryMonthlyCache,
    MAX_CACHED_MONTHLY_ARCHIVES
  );
}

export async function invalidateMonthlyArchiveCacheFrom(
  year: number,
  fromMonth: number
): Promise<void> {
  const keysToDelete: string[] = [];
  for (let m = Math.max(1, fromMonth); m <= 12; m += 1) {
    const key = buildMonthlyArchiveKey(year, m);
    memoryMonthlyCache.delete(key);
    keysToDelete.push(key);
  }
  await Promise.all(
    keysToDelete.map((key) =>
      runStoreOp(MONTHLY_ARCHIVE_STORE_NAME, 'readwrite', (s) => s.delete(key)).catch(
        () => {}
      )
    )
  );
}

export async function loadMonthlyArchiveWithCache<TMember = any>(options: {
  fiscalYear: number;
  periodMonth: number;
  closingId?: string | null;
  expectedUpdatedAt?: string | null;
  forceRefresh?: boolean;
  fetcher: () => Promise<TMember[]>;
  nowMs?: number;
}): Promise<MonthlyArchiveLoadResult<TMember>> {
  const {
    fiscalYear,
    periodMonth,
    closingId = null,
    expectedUpdatedAt = '',
    forceRefresh = false,
    fetcher,
    nowMs = Date.now(),
  } = options;

  const cached = await readCachedMonthlyArchive<TMember>(fiscalYear, periodMonth);
  const stampMatches =
    Boolean(cached) &&
    Boolean(expectedUpdatedAt) &&
    cached!.updatedAt === expectedUpdatedAt &&
    (closingId === null || cached!.closingId === closingId);

  const withinCooldown =
    Boolean(cached) &&
    !expectedUpdatedAt &&
    nowMs - cached!.lastCheckedAt < CLOSING_ARCHIVE_COOLDOWN_MS;

  if (!forceRefresh && cached && (stampMatches || withinCooldown)) {
    const rows = clonePlain(cached.memberSummaries);
    markDataOrigin(rows, 'INDEXEDDB_CACHE', { deep: true });
    return {
      memberSummaries: rows,
      origin: 'INDEXEDDB_CACHE',
      fromCache: true,
    };
  }

  const fresh = await fetcher();
  await writeCachedMonthlyArchive({
    fiscalYear,
    periodMonth,
    closingId,
    updatedAt: String(expectedUpdatedAt || ''),
    memberSummaries: fresh,
    syncedAt: new Date(nowMs).toISOString(),
    lastCheckedAt: nowMs,
  });

  const resultRows = clonePlain(fresh);
  markDataOrigin(resultRows, 'D1_LIVE', { deep: true });
  return {
    memberSummaries: resultRows,
    origin: 'D1_LIVE',
    fromCache: false,
  };
}

// ─── Year-End Archive Cache (RAT-2) ──────────────────────────────────────────

export async function readCachedYearEndArchive<TPreview = any, TAdjustment = any>(
  year: number
): Promise<CachedYearEndArchiveEntry<TPreview, TAdjustment> | null> {
  const key = buildYearEndArchiveKey(year);
  const mem = memoryYearEndCache.get(key);
  if (mem) {
    mem.lastAccessedAt = nextLruTs();
    return clonePlain(mem) as CachedYearEndArchiveEntry<TPreview, TAdjustment>;
  }
  const res = await runStoreOp<CachedYearEndArchiveEntry<TPreview, TAdjustment> | undefined>(
    YEAR_END_ARCHIVE_STORE_NAME,
    'readonly',
    (s) => s.get(key)
  );
  if (!res.ok || !res.value) return null;
  const hydrated: CachedYearEndArchiveEntry<TPreview, TAdjustment> = {
    ...clonePlain(res.value),
    lastAccessedAt: nextLruTs(),
  };
  memoryYearEndCache.set(key, hydrated);
  return clonePlain(hydrated);
}

export async function writeCachedYearEndArchive<TPreview = any, TAdjustment = any>(
  entry: Omit<CachedYearEndArchiveEntry<TPreview, TAdjustment>, 'cacheKey' | 'lastAccessedAt'>
): Promise<void> {
  const record: CachedYearEndArchiveEntry<TPreview, TAdjustment> = {
    ...clonePlain(entry),
    cacheKey: buildYearEndArchiveKey(entry.fiscalYear),
    lastAccessedAt: nextLruTs(),
  };
  memoryYearEndCache.set(record.cacheKey, record);
  await runStoreOp(YEAR_END_ARCHIVE_STORE_NAME, 'readwrite', (s) => s.put(record));
  await pruneStoreLru(
    YEAR_END_ARCHIVE_STORE_NAME,
    memoryYearEndCache,
    MAX_CACHED_YEAR_END_ARCHIVES
  );
}

export async function invalidateYearEndArchiveCache(year: number): Promise<void> {
  const key = buildYearEndArchiveKey(year);
  memoryYearEndCache.delete(key);
  await runStoreOp(YEAR_END_ARCHIVE_STORE_NAME, 'readwrite', (s) => s.delete(key)).catch(
    () => {}
  );
}

export async function loadYearEndArchiveWithCache<TPreview = any, TAdjustment = any>(options: {
  fiscalYear: number;
  expectedStamp: string;
  forceRefresh?: boolean;
  fetcher: () => Promise<{ preview: TPreview; adjustments: TAdjustment[] }>;
  nowMs?: number;
}): Promise<YearEndArchiveLoadResult<TPreview, TAdjustment>> {
  const {
    fiscalYear,
    expectedStamp,
    forceRefresh = false,
    fetcher,
    nowMs = Date.now(),
  } = options;

  const cached = await readCachedYearEndArchive<TPreview, TAdjustment>(fiscalYear);
  const stampMatches =
    Boolean(cached) && Boolean(expectedStamp) && cached!.stamp === expectedStamp;

  if (!forceRefresh && cached && stampMatches) {
    const preview = clonePlain(cached.preview);
    const adjustments = clonePlain(cached.adjustments);
    markDataOrigin(preview, 'INDEXEDDB_CACHE', { deep: true });
    markDataOrigin(adjustments, 'INDEXEDDB_CACHE', { deep: true });
    return {
      preview,
      adjustments,
      origin: 'INDEXEDDB_CACHE',
      fromCache: true,
    };
  }

  const fresh = await fetcher();
  await writeCachedYearEndArchive({
    fiscalYear,
    stamp: expectedStamp,
    preview: fresh.preview,
    adjustments: fresh.adjustments,
    syncedAt: new Date(nowMs).toISOString(),
    lastCheckedAt: nowMs,
  });

  const preview = clonePlain(fresh.preview);
  const adjustments = clonePlain(fresh.adjustments);
  markDataOrigin(preview, 'D1_LIVE', { deep: true });
  markDataOrigin(adjustments, 'D1_LIVE', { deep: true });
  return {
    preview,
    adjustments,
    origin: 'D1_LIVE',
    fromCache: false,
  };
}

export async function clearAllClosingArchiveCache(): Promise<void> {
  memoryMonthlyCache.clear();
  memoryYearEndCache.clear();
  await Promise.all([
    runStoreOp(MONTHLY_ARCHIVE_STORE_NAME, 'readwrite', (s) => s.clear()).catch(() => {}),
    runStoreOp(YEAR_END_ARCHIVE_STORE_NAME, 'readwrite', (s) => s.clear()).catch(() => {}),
  ]);
}
