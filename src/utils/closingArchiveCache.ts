import { markDataOrigin, peekDataOrigin, type DataOrigin } from './dataOrigin';
import {
  computeLocalInventoryValuation,
  type ProductValuationInput,
} from './financialReportCache';

export const CLOSING_ARCHIVE_CACHE_DB_NAME = 'siskop_closing_archive_cache_v1';
export const CLOSING_ARCHIVE_CACHE_DB_VERSION = 2;
export const MONTHLY_ARCHIVE_STORE_NAME = 'monthly_archives';
export const YEAR_END_ARCHIVE_STORE_NAME = 'year_end_archives';
export const RAT_PREVIEW_STORE_NAME = 'rat_previews';
export const CLOSING_ARCHIVE_COOLDOWN_MS = 15_000;
export const RAT_PREVIEW_COOLDOWN_MS = 15_000;
export const MAX_CACHED_MONTHLY_ARCHIVES = 12;
export const MAX_CACHED_YEAR_END_ARCHIVES = 5;
export const MAX_CACHED_RAT_PREVIEWS = 3;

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

export interface CachedRatPreviewEntry<TPayload = any> {
  cacheKey: string; // rat_preview:${year}
  fiscalYear: number;
  previewStamp: string;
  payload: TPayload;
  syncedAt: string;
  lastCheckedAt: number;
  lastAccessedAt: number;
}

export interface HydrateRatPreviewOptions {
  previewOrigin?: DataOrigin;
  membersOrigin?: DataOrigin;
  settings?: {
    reserve_fund_pct?: number;
    member_borrower_pct?: number;
    member_depositor_pct?: number;
    management_fund_pct?: number;
    employee_fund_pct?: number;
    social_fund_pct?: number;
    education_fund_pct?: number;
    payout_method?: 'CASH_PAYOUT' | 'CREDIT_SAVINGS' | string;
    shu_distribution_basis?: 'ACCRUAL' | 'REALIZED_CASH' | string;
  } | null;
  exMemberUnclaimedShuMode?: 'CASH_PAYOUT' | 'ACCRUED_PAYABLE';
}

const memoryMonthlyCache = new Map<string, CachedMonthlyArchiveEntry<any>>();
const memoryYearEndCache = new Map<string, CachedYearEndArchiveEntry<any, any>>();
const memoryRatPreviewCache = new Map<string, CachedRatPreviewEntry<any>>();
const ratPreviewCooldownMap = new Map<number, number>();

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

export function buildRatPreviewKey(year: number): string {
  return `rat_preview:${year}`;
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
          if (!db.objectStoreNames.contains(RAT_PREVIEW_STORE_NAME)) {
            db.createObjectStore(RAT_PREVIEW_STORE_NAME, { keyPath: 'cacheKey' });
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
      req.onblocked = () => {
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
      if (
        db.objectStoreNames &&
        typeof db.objectStoreNames.contains === 'function' &&
        !db.objectStoreNames.contains(storeName)
      ) {
        resolve({ ok: false });
        return;
      }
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
  maxEntries: number,
  onEvict?: (victim: { cacheKey: string; fiscalYear?: number }) => void
): Promise<void> {
  if (memMap.size > maxEntries) {
    const sorted = Array.from(memMap.values()).sort(
      (a, b) => a.lastAccessedAt - b.lastAccessedAt
    );
    for (const victim of sorted.slice(0, sorted.length - maxEntries)) {
      memMap.delete(victim.cacheKey);
      onEvict?.(victim as { cacheKey: string; fiscalYear?: number });
    }
  }
  const allRes = await runStoreOp<
    Array<{ cacheKey: string; fiscalYear?: number; lastAccessedAt?: number }>
  >(storeName, 'readonly', (s) => s.getAll());
  if (!allRes.ok || !Array.isArray(allRes.value) || allRes.value.length <= maxEntries) {
    return;
  }
  const sorted = [...allRes.value].sort(
    (a, b) => (a.lastAccessedAt ?? 0) - (b.lastAccessedAt ?? 0)
  );
  for (const victim of sorted.slice(0, sorted.length - maxEntries)) {
    if (victim?.cacheKey) {
      memMap.delete(victim.cacheKey);
      onEvict?.(victim);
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

// ─── Running-Year Preview Cache & 894-Member Hydration (RAT-1) ───────────────

export function isRatPreviewWithinCooldown(
  year: number,
  nowMs = Date.now()
): boolean {
  const lastChecked = ratPreviewCooldownMap.get(year);
  if (lastChecked === undefined) return false;
  const elapsed = nowMs - lastChecked;
  return elapsed >= 0 && elapsed < RAT_PREVIEW_COOLDOWN_MS;
}

export function markRatPreviewChecked(
  year: number,
  nowMs = Date.now()
): void {
  ratPreviewCooldownMap.set(year, nowMs);
  const key = buildRatPreviewKey(year);
  const mem = memoryRatPreviewCache.get(key);
  if (mem) {
    mem.lastCheckedAt = nowMs;
    mem.lastAccessedAt = nextLruTs();
  }
}

export async function getCachedRatPreview<TPayload = any>(
  year: number
): Promise<CachedRatPreviewEntry<TPayload> | null> {
  const key = buildRatPreviewKey(year);
  const mem = memoryRatPreviewCache.get(key);
  if (mem) {
    mem.lastAccessedAt = nextLruTs();
    return clonePlain(mem) as CachedRatPreviewEntry<TPayload>;
  }
  const res = await runStoreOp<CachedRatPreviewEntry<TPayload> | undefined>(
    RAT_PREVIEW_STORE_NAME,
    'readonly',
    (s) => s.get(key)
  );
  if (!res.ok || !res.value) return null;
  const hydrated: CachedRatPreviewEntry<TPayload> = {
    ...clonePlain(res.value),
    lastAccessedAt: nextLruTs(),
  };
  memoryRatPreviewCache.set(key, hydrated);
  return clonePlain(hydrated);
}

export async function setCachedRatPreview<TPayload = any>(
  year: number,
  data: {
    payload: TPayload;
    previewStamp: string;
    syncedAt: string;
    lastCheckedAt?: number;
  }
): Promise<void> {
  const nowMs = data.lastCheckedAt ?? Date.now();
  const record: CachedRatPreviewEntry<TPayload> = {
    cacheKey: buildRatPreviewKey(year),
    fiscalYear: year,
    previewStamp: String(data.previewStamp || ''),
    payload: clonePlain(data.payload),
    syncedAt: data.syncedAt,
    lastCheckedAt: nowMs,
    lastAccessedAt: nextLruTs(),
  };
  memoryRatPreviewCache.set(record.cacheKey, record);
  ratPreviewCooldownMap.set(year, nowMs);
  await runStoreOp(RAT_PREVIEW_STORE_NAME, 'readwrite', (s) => s.put(record));
  await pruneStoreLru(
    RAT_PREVIEW_STORE_NAME,
    memoryRatPreviewCache,
    MAX_CACHED_RAT_PREVIEWS,
    (victim) => {
      if (typeof victim.fiscalYear === 'number') {
        ratPreviewCooldownMap.delete(victim.fiscalYear);
      } else {
        const match = String(victim.cacheKey || '').match(/^rat_preview:(\d+)$/);
        if (match) ratPreviewCooldownMap.delete(Number(match[1]));
      }
    }
  );
}

export async function invalidateRatPreviewCache(year?: number): Promise<void> {
  if (year !== undefined && Number.isFinite(year)) {
    const key = buildRatPreviewKey(year);
    memoryRatPreviewCache.delete(key);
    ratPreviewCooldownMap.delete(year);
    await runStoreOp(RAT_PREVIEW_STORE_NAME, 'readwrite', (s) => s.delete(key)).catch(
      () => {}
    );
    return;
  }
  memoryRatPreviewCache.clear();
  ratPreviewCooldownMap.clear();
  await runStoreOp(RAT_PREVIEW_STORE_NAME, 'readwrite', (s) => s.clear()).catch(() => {});
}

/**
 * Pure 894-member hydration engine for RAT-1: merges compact server contribution rows
 * (`?skip_member_profiles=1`) with local cached `'anggota'` rows (including 0-contribution
 * active members) and preserves `PENDING_RAT` ex-members with Rp 0 discrepancy vs server.
 */
export function hydrateRatPreviewWithCachedMembers<TPreview extends Record<string, any>>(
  compactPreview: TPreview,
  cachedActiveMembers: ReadonlyArray<Record<string, any>>,
  options?: HydrateRatPreviewOptions
): TPreview {
  const previewOrigin: DataOrigin =
    options?.previewOrigin ?? peekDataOrigin(compactPreview) ?? 'D1_LIVE';
  const membersOrigin: DataOrigin =
    options?.membersOrigin ?? peekDataOrigin(cachedActiveMembers) ?? 'INDEXEDDB_CACHE';

  const nextPreview = clonePlain(compactPreview) as Record<string, any>;
  const rawRows: Array<Record<string, any>> = Array.isArray(nextPreview.memberRows)
    ? nextPreview.memberRows
    : [];

  if (nextPreview.isClosed) {
    const closedRows = rawRows.map((row) => {
      const tagged = {
        ...row,
        memberProfileOrigin: (row.memberProfileOrigin as DataOrigin | undefined) ?? previewOrigin,
        contributionOrigin: (row.contributionOrigin as DataOrigin | undefined) ?? previewOrigin,
      };
      markDataOrigin(tagged, previewOrigin, { deep: false });
      return tagged;
    });
    nextPreview.memberRows = closedRows;
    markDataOrigin(nextPreview, previewOrigin, { deep: false });
    return nextPreview as TPreview;
  }

  const exMemberRowsRaw: Array<Record<string, any>> = [];
  const exMemberIds = new Set<string>();
  for (const r of rawRows) {
    if (!r || !r.memberId) continue;
    const isEx = Boolean(
      r.isExMember ||
        r.settlementId ||
        r.memberStatus === 'RESIGNED' ||
        r.memberStatus === 'RESIGNED_DEBT'
    );
    if (isEx) {
      exMemberRowsRaw.push(r);
      exMemberIds.add(String(r.memberId));
    }
  }

  const activeContribById = new Map<
    string,
    {
      totalSavingsContribution: number;
      totalTransactionContribution: number;
      raw: Record<string, any>;
    }
  >();
  for (const r of rawRows) {
    if (!r || !r.memberId) continue;
    const mId = String(r.memberId);
    if (exMemberIds.has(mId)) continue;
    activeContribById.set(mId, {
      totalSavingsContribution: Math.max(0, Math.round(Number(r.totalSavingsContribution) || 0)),
      totalTransactionContribution: Math.max(
        0,
        Math.round(Number(r.totalTransactionContribution) || 0)
      ),
      raw: r,
    });
  }

  const cachedMemberById = new Map<string, Record<string, any>>();
  for (const m of cachedActiveMembers ?? []) {
    if (m && m.id) {
      cachedMemberById.set(String(m.id), m);
    }
  }

  interface HydratedInputRow {
    memberId: string;
    nrp: string;
    nama: string;
    nomor_referensi: string | null;
    satker: string | null;
    tanggal_lahir: string | null;
    memberStatus: 'ACTIVE' | 'RESIGNED' | 'RESIGNED_DEBT';
    isExMember: boolean;
    settlementId: string | null;
    settlementDate: string | null;
    activeSisaKliring: number;
    totalSavingsContribution: number;
    totalTransactionContribution: number;
    memberProfileOrigin: DataOrigin;
    contributionOrigin: DataOrigin;
    payoutStatus?: string;
    exMemberPayoutMode?: 'CASH_PAYOUT' | 'ACCRUED_PAYABLE' | 'OFFSET_TO_DEBT';
  }

  const memberInputs: HydratedInputRow[] = [];
  const seenActiveIds = new Set<string>();

  for (const m of cachedActiveMembers ?? []) {
    if (!m || !m.id) continue;
    const mId = String(m.id);
    if (exMemberIds.has(mId) || seenActiveIds.has(mId)) continue;
    const isActive =
      String(m.status || 'aktif').toLowerCase() === 'aktif' &&
      String(m.membership_status || 'ACTIVE').toUpperCase() === 'ACTIVE';
    if (!isActive) continue;

    seenActiveIds.add(mId);
    const contrib = activeContribById.get(mId);
    const memberProfileOrigin = peekDataOrigin(m) ?? membersOrigin;
    memberInputs.push({
      memberId: mId,
      nrp: String(m.nrp ?? ''),
      nama: String(m.nama ?? ''),
      nomor_referensi: (m.nomor_referensi ?? null) as string | null,
      satker: (m.satker ?? null) as string | null,
      tanggal_lahir: (m.tanggal_lahir ?? null) as string | null,
      memberStatus: 'ACTIVE',
      isExMember: false,
      settlementId: null,
      settlementDate: null,
      activeSisaKliring: 0,
      totalSavingsContribution: contrib?.totalSavingsContribution ?? 0,
      totalTransactionContribution: contrib?.totalTransactionContribution ?? 0,
      memberProfileOrigin,
      contributionOrigin: previewOrigin,
    });
  }

  for (const [mId, contrib] of activeContribById.entries()) {
    if (seenActiveIds.has(mId) || exMemberIds.has(mId)) continue;
    seenActiveIds.add(mId);
    const fallbackMember = cachedMemberById.get(mId);
    const memberProfileOrigin = fallbackMember
      ? (peekDataOrigin(fallbackMember) ?? membersOrigin)
      : previewOrigin;
    memberInputs.push({
      memberId: mId,
      nrp: String(fallbackMember?.nrp ?? contrib.raw?.nrp ?? ''),
      nama: String(fallbackMember?.nama ?? contrib.raw?.nama ?? ''),
      nomor_referensi: (fallbackMember?.nomor_referensi ??
        contrib.raw?.nomor_referensi ??
        null) as string | null,
      satker: (fallbackMember?.satker ?? contrib.raw?.satker ?? null) as string | null,
      tanggal_lahir: (fallbackMember?.tanggal_lahir ??
        contrib.raw?.tanggal_lahir ??
        null) as string | null,
      memberStatus: 'ACTIVE',
      isExMember: false,
      settlementId: null,
      settlementDate: null,
      activeSisaKliring: 0,
      totalSavingsContribution: contrib.totalSavingsContribution,
      totalTransactionContribution: contrib.totalTransactionContribution,
      memberProfileOrigin,
      contributionOrigin: previewOrigin,
    });
  }

  for (const ex of exMemberRowsRaw) {
    const mId = String(ex.memberId);
    const activeSisaKliring = Math.max(0, Math.round(Number(ex.activeSisaKliring ?? 0)));
    const memberStatus: 'RESIGNED' | 'RESIGNED_DEBT' =
      ex.memberStatus === 'RESIGNED_DEBT' || activeSisaKliring > 0
        ? 'RESIGNED_DEBT'
        : 'RESIGNED';
    memberInputs.push({
      memberId: mId,
      nrp: String(ex.nrp ?? ''),
      nama: String(ex.nama ?? 'Eks-Anggota'),
      nomor_referensi: (ex.nomor_referensi ?? null) as string | null,
      satker: (ex.satker ?? null) as string | null,
      tanggal_lahir: (ex.tanggal_lahir ?? null) as string | null,
      memberStatus,
      isExMember: true,
      settlementId: (ex.settlementId ?? null) as string | null,
      settlementDate: (ex.settlementDate ?? null) as string | null,
      activeSisaKliring,
      totalSavingsContribution: Math.max(0, Math.round(Number(ex.totalSavingsContribution) || 0)),
      totalTransactionContribution: Math.max(
        0,
        Math.round(Number(ex.totalTransactionContribution) || 0)
      ),
      memberProfileOrigin: (ex.memberProfileOrigin as DataOrigin | undefined) ?? previewOrigin,
      contributionOrigin: previewOrigin,
      ...(ex.payoutStatus !== undefined ? { payoutStatus: ex.payoutStatus } : {}),
      ...(ex.exMemberPayoutMode !== undefined
        ? { exMemberPayoutMode: ex.exMemberPayoutMode }
        : {}),
    });
  }

  const netShuAmount = Math.round(Number(nextPreview.netShuAmount) || 0);
  const deferredMargin = Math.max(
    0,
    Math.round(
      Number(
        nextPreview.deferredStoreCreditMargin ??
          nextPreview.liquidity?.deferredStoreCreditMargin ??
          0
      )
    )
  );
  const realizedCashShu = Math.max(0, netShuAmount - deferredMargin);

  const settingsOpt = options?.settings ?? null;
  const basis: 'ACCRUAL' | 'REALIZED_CASH' =
    String(
      settingsOpt?.shu_distribution_basis ?? nextPreview.shuDistributionBasis ?? 'ACCRUAL'
    ).toUpperCase() === 'REALIZED_CASH'
      ? 'REALIZED_CASH'
      : 'ACCRUAL';
  const distributableShuBase =
    settingsOpt !== null
      ? basis === 'REALIZED_CASH'
        ? realizedCashShu
        : netShuAmount
      : Math.max(
          0,
          Math.round(
            Number(
              nextPreview.distributableShuBase ??
                (basis === 'REALIZED_CASH' ? realizedCashShu : netShuAmount)
            )
          )
        );

  let reserveFundAmount: number;
  let memberBorrowerPool: number;
  let memberDepositorPool: number;
  let managementFundAmount: number;
  let employeeFundAmount: number;
  let socialFundAmount: number;
  let educationFundAmount: number;
  let otherFundAmount: number;
  let memberShuTotal: number;
  let jasaUsahaPool: number;
  let jasaModalPool: number;

  if (settingsOpt) {
    const distributableShu = Math.max(0, Math.round(Number(distributableShuBase) || 0));
    reserveFundAmount = Math.round(
      distributableShu * (Number(settingsOpt.reserve_fund_pct ?? 20) / 100)
    );
    memberBorrowerPool = Math.round(
      distributableShu * (Number(settingsOpt.member_borrower_pct ?? 30) / 100)
    );
    memberDepositorPool = Math.round(
      distributableShu * (Number(settingsOpt.member_depositor_pct ?? 25) / 100)
    );
    managementFundAmount = Math.round(
      distributableShu * (Number(settingsOpt.management_fund_pct ?? 10) / 100)
    );
    employeeFundAmount = Math.round(
      distributableShu * (Number(settingsOpt.employee_fund_pct ?? 5) / 100)
    );
    socialFundAmount = Math.round(
      distributableShu * (Number(settingsOpt.social_fund_pct ?? 5) / 100)
    );
    educationFundAmount = Math.max(
      0,
      distributableShu -
        reserveFundAmount -
        memberBorrowerPool -
        memberDepositorPool -
        managementFundAmount -
        employeeFundAmount -
        socialFundAmount
    );
    memberShuTotal = memberBorrowerPool + memberDepositorPool;
    otherFundAmount =
      managementFundAmount + employeeFundAmount + socialFundAmount + educationFundAmount;
    jasaUsahaPool = memberBorrowerPool;
    jasaModalPool = memberDepositorPool;
  } else {
    reserveFundAmount = Math.round(Number(nextPreview.reserveFundAmount) || 0);
    memberBorrowerPool = Math.round(
      Number(nextPreview.memberBorrowerPool ?? nextPreview.jasaUsahaPool) || 0
    );
    memberDepositorPool = Math.round(
      Number(nextPreview.memberDepositorPool ?? nextPreview.jasaModalPool) || 0
    );
    managementFundAmount = Math.round(Number(nextPreview.managementFundAmount) || 0);
    employeeFundAmount = Math.round(Number(nextPreview.employeeFundAmount) || 0);
    socialFundAmount = Math.round(Number(nextPreview.socialFundAmount) || 0);
    educationFundAmount = Math.round(Number(nextPreview.educationFundAmount) || 0);
    otherFundAmount = Math.round(
      Number(
        nextPreview.otherFundAmount ??
          managementFundAmount + employeeFundAmount + socialFundAmount + educationFundAmount
      ) || 0
    );
    memberShuTotal = Math.round(
      Number(nextPreview.memberShuTotal ?? memberBorrowerPool + memberDepositorPool) || 0
    );
    jasaUsahaPool = Math.round(Number(nextPreview.jasaUsahaPool ?? memberBorrowerPool) || 0);
    jasaModalPool = Math.round(Number(nextPreview.jasaModalPool ?? memberDepositorPool) || 0);
  }

  const inferredExAccrued =
    Number(nextPreview.shuAccruedPayable || 0) > 0 ||
    exMemberRowsRaw.some(
      (r) =>
        r.exMemberPayoutMode === 'ACCRUED_PAYABLE' ||
        String(r.payoutStatus || '').toUpperCase() === 'ACCRUED_PAYABLE'
    );
  const exMemberUnclaimedMode: 'CASH_PAYOUT' | 'ACCRUED_PAYABLE' =
    options?.exMemberUnclaimedShuMode !== undefined
      ? options.exMemberUnclaimedShuMode === 'ACCRUED_PAYABLE'
        ? 'ACCRUED_PAYABLE'
        : 'CASH_PAYOUT'
      : inferredExAccrued
        ? 'ACCRUED_PAYABLE'
        : 'CASH_PAYOUT';

  const totalAllMembersSavings = memberInputs.reduce(
    (sum, m) => sum + m.totalSavingsContribution,
    0
  );
  const totalAllMembersTransactions = memberInputs.reduce(
    (sum, m) => sum + m.totalTransactionContribution,
    0
  );

  const memberRows = memberInputs.map((m) => {
    const jasaModalAmount =
      totalAllMembersSavings > 0
        ? Math.round((m.totalSavingsContribution / totalAllMembersSavings) * jasaModalPool)
        : 0;
    const jasaUsahaAmount =
      totalAllMembersTransactions > 0
        ? Math.round(
            (m.totalTransactionContribution / totalAllMembersTransactions) * jasaUsahaPool
          )
        : 0;
    const totalShuReceived = jasaModalAmount + jasaUsahaAmount;

    if (!m.isExMember) {
      const row = {
        memberId: m.memberId,
        nrp: m.nrp,
        nama: m.nama,
        nomor_referensi: m.nomor_referensi,
        satker: m.satker,
        tanggal_lahir: m.tanggal_lahir,
        memberStatus: 'ACTIVE' as const,
        isExMember: false,
        settlementId: null,
        settlementDate: null,
        activeSisaKliring: 0,
        sisaKliringDeduction: 0,
        remainingSisaKliringAfterShu: 0,
        totalSavingsContribution: m.totalSavingsContribution,
        totalTransactionContribution: m.totalTransactionContribution,
        jasaModalAmount,
        jasaUsahaAmount,
        totalShuReceived,
        netShuPayable: totalShuReceived,
        memberProfileOrigin: m.memberProfileOrigin,
        contributionOrigin: m.contributionOrigin,
      };
      markDataOrigin(row, previewOrigin, { deep: false });
      return row;
    }

    const activeSisaKliring = Math.max(0, Math.round(Number(m.activeSisaKliring ?? 0)));
    const sisaKliringDeduction =
      activeSisaKliring > 0 ? Math.min(totalShuReceived, activeSisaKliring) : 0;
    const remainingSisaKliringAfterShu = Math.max(0, activeSisaKliring - sisaKliringDeduction);
    const netShuPayable = Math.max(0, totalShuReceived - sisaKliringDeduction);
    const exMemberPayoutMode: 'CASH_PAYOUT' | 'ACCRUED_PAYABLE' | 'OFFSET_TO_DEBT' =
      sisaKliringDeduction > 0 && netShuPayable === 0
        ? 'OFFSET_TO_DEBT'
        : exMemberUnclaimedMode === 'ACCRUED_PAYABLE'
          ? 'ACCRUED_PAYABLE'
          : 'CASH_PAYOUT';

    const row = {
      memberId: m.memberId,
      nrp: m.nrp,
      nama: m.nama,
      nomor_referensi: m.nomor_referensi,
      satker: m.satker,
      tanggal_lahir: m.tanggal_lahir,
      memberStatus: m.memberStatus,
      isExMember: true,
      settlementId: m.settlementId,
      settlementDate: m.settlementDate,
      activeSisaKliring,
      sisaKliringDeduction,
      remainingSisaKliringAfterShu,
      totalSavingsContribution: m.totalSavingsContribution,
      totalTransactionContribution: m.totalTransactionContribution,
      jasaModalAmount,
      jasaUsahaAmount,
      totalShuReceived,
      netShuPayable,
      exMemberPayoutMode,
      memberProfileOrigin: m.memberProfileOrigin,
      contributionOrigin: m.contributionOrigin,
    };
    markDataOrigin(row, previewOrigin, { deep: false });
    return row;
  });

  memberRows.sort((a, b) =>
    b.totalShuReceived !== a.totalShuReceived
      ? b.totalShuReceived - a.totalShuReceived
      : String(a.nama || '').localeCompare(String(b.nama || ''), 'id')
  );

  const totalDistributedToMembers = memberRows.reduce((s, r) => s + r.totalShuReceived, 0);
  const exMemberRows = memberRows.filter((r) => r.isExMember);
  const activeMemberRows = memberRows.filter((r) => !r.isExMember);
  const exMemberCount = exMemberRows.length;
  const exMemberShuTotal = exMemberRows.reduce((s, r) => s + r.totalShuReceived, 0);
  const totalSisaKliringOffset = exMemberRows.reduce(
    (s, r) => s + Math.max(0, Math.round(Number(r.sisaKliringDeduction ?? 0))),
    0
  );
  const exMemberNetTotal = exMemberRows.reduce(
    (s, r) => s + Math.max(0, Math.round(Number(r.netShuPayable ?? r.totalShuReceived))),
    0
  );
  const exMemberCashOut =
    exMemberUnclaimedMode === 'ACCRUED_PAYABLE' ? 0 : exMemberNetTotal;
  const shuAccruedPayable =
    exMemberUnclaimedMode === 'ACCRUED_PAYABLE' ? exMemberNetTotal : 0;
  const activeMembersTotalShu = activeMemberRows.reduce((s, r) => s + r.totalShuReceived, 0);

  const closingCashBalance = Math.round(Number(nextPreview.closingCashBalance) || 0);
  const closingMemberSavings = Math.round(Number(nextPreview.closingMemberSavings) || 0);
  const payoutMethod: 'CASH_PAYOUT' | 'CREDIT_SAVINGS' =
    settingsOpt?.payout_method !== undefined
      ? String(settingsOpt.payout_method).toUpperCase() === 'CREDIT_SAVINGS'
        ? 'CREDIT_SAVINGS'
        : 'CASH_PAYOUT'
      : Math.round(Number(nextPreview.postShuMemberSavings) || 0) > closingMemberSavings
        ? 'CREDIT_SAVINGS'
        : 'CASH_PAYOUT';

  const postShuCashBalance =
    payoutMethod === 'CASH_PAYOUT'
      ? closingCashBalance -
        (exMemberCount === 0
          ? memberShuTotal
          : activeMembersTotalShu + exMemberCashOut)
      : closingCashBalance - exMemberCashOut;
  const postShuMemberSavings =
    payoutMethod === 'CREDIT_SAVINGS'
      ? closingMemberSavings +
        (exMemberCount === 0 ? totalDistributedToMembers : activeMembersTotalShu)
      : closingMemberSavings;

  const hydratedPreview = {
    ...nextPreview,
    postShuCashBalance,
    postShuMemberSavings,
    reserveFundAmount,
    memberBorrowerPool,
    memberDepositorPool,
    managementFundAmount,
    employeeFundAmount,
    socialFundAmount,
    educationFundAmount,
    otherFundAmount,
    memberShuTotal,
    jasaUsahaPool,
    jasaModalPool,
    totalDistributedToMembers,
    totalAllMembersSavings,
    totalAllMembersTransactions,
    memberRows,
    realizedCashShu,
    shuDistributionBasis: basis,
    distributableShuBase: Math.max(0, Math.round(Number(distributableShuBase) || 0)),
    ...(exMemberCount > 0 || nextPreview.shuAccruedPayable !== undefined
      ? { shuAccruedPayable }
      : {}),
    ...(exMemberCount > 0 || nextPreview.totalSisaKliringOffset !== undefined
      ? { totalSisaKliringOffset }
      : {}),
    ...(exMemberCount > 0 || nextPreview.exMemberCount !== undefined
      ? { exMemberCount, exMemberShuTotal }
      : {}),
  };

  markDataOrigin(hydratedPreview, previewOrigin, { deep: false });
  return hydratedPreview as unknown as TPreview;
}

export async function clearAllClosingArchiveCache(): Promise<void> {
  memoryMonthlyCache.clear();
  memoryYearEndCache.clear();
  memoryRatPreviewCache.clear();
  ratPreviewCooldownMap.clear();
  await Promise.all([
    runStoreOp(MONTHLY_ARCHIVE_STORE_NAME, 'readwrite', (s) => s.clear()).catch(() => {}),
    runStoreOp(YEAR_END_ARCHIVE_STORE_NAME, 'readwrite', (s) => s.clear()).catch(() => {}),
    runStoreOp(RAT_PREVIEW_STORE_NAME, 'readwrite', (s) => s.clear()).catch(() => {}),
  ]);
}
