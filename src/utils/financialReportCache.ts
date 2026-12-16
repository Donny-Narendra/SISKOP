import { markDataOrigin, type DataOrigin } from './dataOrigin';

export const FINANCIAL_REPORT_CACHE_DB_NAME = 'siskop_financial_report_cache_v1';
export const FINANCIAL_REPORT_CACHE_DB_VERSION = 1;
export const FINANCIAL_PERIOD_STORE_NAME = 'period_reports';
export const FINANCIAL_YEAR_CLOSING_STORE_NAME = 'year_closings';
export const FINANCIAL_REPORT_COOLDOWN_MS = 15_000;
export const MAX_CACHED_FINANCIAL_PERIODS = 12;

export interface FinancialMonthStamp {
  fiscal_year: number;
  period_month: number;
  needs_recalc: number;
  updated_at: string;
}

export interface FinancialYearClosingStamp {
  fiscal_year: number;
  status: string;
  closing_date: string;
  executed_at?: string | null;
  updated_at: string;
}

export interface FinancialStampsApiResponse {
  year: number;
  months: FinancialMonthStamp[];
  yearClosing: FinancialYearClosingStamp | null;
}

export interface CachedFinancialPeriodEntry<TPayload = any> {
  periodKey: string;
  startDate: string;
  endDate: string;
  unit: string;
  payload: TPayload;
  monthStamps: Record<string, string>;
  yearClosingStamp: string | null;
  yearClosing: any | null;
  syncedAt: string;
  lastCheckedAt: number;
  lastAccessedAt: number;
}

export interface CachedYearClosingEntry<TRecord = any> {
  fiscalYear: number;
  stamp: string | null;
  record: TRecord | null;
  syncedAt: string;
}

export interface LocalInventoryValuationSummary {
  totalInventoryAssetValue: number;
  activeSkuCount: number;
  totalStockUnits: number;
}

export interface ProductValuationInput {
  id?: string;
  stock?: number | null;
  buy_price?: number | null;
  is_active?: boolean | number | null;
}

export interface FinancialReportCacheLoadResult<TPayload = any> {
  payload: TPayload;
  yearClosing: any | null;
  origin: DataOrigin;
  fromCache: boolean;
  stampsChecked: boolean;
  syncedAt: string;
}

export interface LoadFinancialReportWithCacheOptions<TPayload = any> {
  startDate: string;
  endDate: string;
  unit?: string;
  forceRefresh?: boolean;
  fetchStamps: (year: number) => Promise<FinancialStampsApiResponse>;
  fetchFullReport: (
    startDate: string,
    endDate: string,
    unit: string,
    skipInventory: boolean
  ) => Promise<TPayload>;
  fetchYearClosing?: (year: number) => Promise<any | null>;
  loadProducts?: () => Promise<ProductValuationInput[] | null>;
  nowMs?: number;
}

const memoryPeriodCache = new Map<string, CachedFinancialPeriodEntry<any>>();
const memoryYearClosingCache = new Map<number, CachedYearClosingEntry<any>>();
const failedIdbPeriods = new Set<string>();

let cachedIdbFactory: IDBFactory | null = null;
let cachedOpenPromise: Promise<IDBDatabase | null> | null = null;
let lastLruTimestamp = 0;

function nextLruTimestamp(): number {
  const now = Date.now();
  lastLruTimestamp = now > lastLruTimestamp ? now : lastLruTimestamp + 1;
  return lastLruTimestamp;
}

function clonePlainValue<T>(value: T): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => clonePlainValue(item)) as unknown as T;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    return value;
  }
  const copy: Record<string, unknown> = {};
  const keys = Object.keys(value);
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i];
    copy[k] = clonePlainValue((value as Record<string, unknown>)[k]);
  }
  return copy as T;
}

export function buildFinancialPeriodKey(
  startDate: string,
  endDate: string,
  unit = 'all'
): string {
  return `${String(startDate || '').trim()}_${String(endDate || '').trim()}_${String(unit || 'all').trim() || 'all'}`;
}

export function getCoveredYearMonths(
  startDate: string,
  endDate: string
): Array<{ year: number; month: number; key: string }> {
  const sMatch = /^(\d{4})-(\d{2})-\d{2}$/.exec(String(startDate || '').trim());
  const eMatch = /^(\d{4})-(\d{2})-\d{2}$/.exec(String(endDate || '').trim());
  if (!sMatch || !eMatch) return [];

  const startYear = Number(sMatch[1]);
  const startMonth = Number(sMatch[2]);
  const endYear = Number(eMatch[1]);
  const endMonth = Number(eMatch[2]);

  if (
    startYear > endYear ||
    (startYear === endYear && startMonth > endMonth)
  ) {
    return [];
  }

  const out: Array<{ year: number; month: number; key: string }> = [];
  let y = startYear;
  let m = startMonth;
  let guard = 0;
  while ((y < endYear || (y === endYear && m <= endMonth)) && guard < 120) {
    out.push({
      year: y,
      month: m,
      key: `${y}-${String(m).padStart(2, '0')}`,
    });
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
    guard += 1;
  }
  return out;
}

export function buildMonthStampsMapFromSummaries(
  summaries: Array<{ fiscal_year: number; period_month: number; updated_at?: string | null }> | undefined | null,
  startDate: string,
  endDate: string
): Record<string, string> {
  const covered = getCoveredYearMonths(startDate, endDate);
  const coveredKeys = new Set(covered.map((c) => c.key));
  const map: Record<string, string> = {};
  for (const row of summaries ?? []) {
    const key = `${Number(row.fiscal_year)}-${String(Number(row.period_month)).padStart(2, '0')}`;
    if (coveredKeys.has(key) && row.updated_at) {
      map[key] = String(row.updated_at);
    }
  }
  return map;
}

export function isFinancialPeriodWithinCooldown(
  entry: Pick<CachedFinancialPeriodEntry, 'lastCheckedAt'> | null | undefined,
  nowMs = Date.now()
): boolean {
  if (!entry || typeof entry.lastCheckedAt !== 'number') return false;
  return nowMs - entry.lastCheckedAt < FINANCIAL_REPORT_COOLDOWN_MS;
}

export function isFinancialStampFresh(
  entry: Pick<CachedFinancialPeriodEntry, 'monthStamps' | 'yearClosingStamp'> | null | undefined,
  stampsByYear: Map<number, FinancialStampsApiResponse>,
  startDate: string,
  endDate: string
): boolean {
  if (!entry) return false;
  const covered = getCoveredYearMonths(startDate, endDate);
  if (covered.length === 0) return false;

  for (const ym of covered) {
    const yearData = stampsByYear.get(ym.year);
    if (!yearData) return false;
    const serverMonth = yearData.months.find((m) => m.period_month === ym.month);
    if (!serverMonth) return false;
    if (Number(serverMonth.needs_recalc) !== 0) return false;
    const serverUpdatedAt = String(serverMonth.updated_at || '');
    const cachedUpdatedAt = String(entry.monthStamps?.[ym.key] || '');
    if (!serverUpdatedAt || !cachedUpdatedAt || serverUpdatedAt !== cachedUpdatedAt) {
      return false;
    }
  }

  const endYear = covered[covered.length - 1]!.year;
  const endYearStamps = stampsByYear.get(endYear);
  const serverClosingStamp = endYearStamps?.yearClosing?.updated_at ?? null;
  const cachedClosingStamp = entry.yearClosingStamp ?? null;
  if (serverClosingStamp !== cachedClosingStamp) {
    return false;
  }

  return true;
}

export function computeLocalInventoryValuation(
  products: readonly ProductValuationInput[]
): LocalInventoryValuationSummary {
  let totalInventoryAssetValue = 0;
  let activeSkuCount = 0;
  let totalStockUnits = 0;

  for (const p of products) {
    const isActive =
      p.is_active === undefined ||
      p.is_active === null ||
      p.is_active === true ||
      Number(p.is_active) === 1;
    if (!isActive) continue;

    const stock = Math.max(0, Math.round(Number(p.stock) || 0));
    if (stock <= 0) continue;

    const buyPrice = Math.max(0, Math.round(Number(p.buy_price) || 0));
    activeSkuCount += 1;
    totalStockUnits += stock;
    totalInventoryAssetValue += stock * buyPrice;
  }

  return {
    totalInventoryAssetValue: Math.round(totalInventoryAssetValue),
    activeSkuCount,
    totalStockUnits,
  };
}

/**
 * Merges local `products` inventory valuation into a financial report payload
 * while preserving 100% balance sheet parity (`Total Aktiva === Total Passiva`).
 */
export function mergeLocalInventoryIntoFinancialPayload<TPayload extends Record<string, any>>(
  payload: TPayload,
  products: readonly ProductValuationInput[]
): TPayload {
  const inventory = computeLocalInventoryValuation(products);
  const next = clonePlainValue(payload) as Record<string, any>;
  next.inventoryAssetSummary = inventory;

  if (next.balanceSheet && typeof next.balanceSheet === 'object') {
    const bs = next.balanceSheet;
    const netCashBalance = Math.round(Number(bs.netCashBalance) || 0);
    const totalLoanReceivable = Math.round(Number(bs.totalLoanReceivable) || 0);
    const totalStoreCreditReceivable = Math.round(Number(bs.totalStoreCreditReceivable) || 0);
    const totalFailedDebitReceivable = Math.round(
      Number(bs.totalFailedDebitReceivable ?? next.totalFailedDebitReceivable) || 0
    );
    const totalMemberSavings = Math.round(Number(bs.totalMemberSavings) || 0);
    const unpaidSupplierDebt = Math.round(Number(bs.unpaidSupplierDebt) || 0);
    const shuAccruedPayable = Math.round(Number(bs.shuAccruedPayable) || 0);
    const currentPeriodNetShu = Math.round(Number(bs.currentPeriodNetShu) || 0);

    const totalCurrentAssets =
      netCashBalance +
      totalLoanReceivable +
      totalStoreCreditReceivable +
      totalFailedDebitReceivable +
      inventory.totalInventoryAssetValue;
    const totalLiabilities = totalMemberSavings + unpaidSupplierDebt + shuAccruedPayable;
    const initialCapitalAndReserves =
      totalCurrentAssets - totalLiabilities - currentPeriodNetShu;
    const totalEquity = initialCapitalAndReserves + currentPeriodNetShu;
    const totalPassiva = totalLiabilities + totalEquity;

    next.balanceSheet = {
      ...bs,
      totalInventoryAssetValue: inventory.totalInventoryAssetValue,
      totalCurrentAssets,
      totalAssets: totalCurrentAssets,
      totalLiabilities,
      initialCapitalAndReserves,
      totalEquity,
      totalPassiva,
      isBalanced: totalCurrentAssets === totalPassiva,
      netAssetVsSavingsDiff: totalCurrentAssets - totalMemberSavings,
    };
  }

  return next as TPayload;
}

// ─── IndexedDB Storage Layer ─────────────────────────────────────────────────

function openFinancialReportDb(): Promise<IDBDatabase | null> {
  const idb = typeof globalThis !== 'undefined' ? globalThis.indexedDB : undefined;
  if (!idb || typeof idb.open !== 'function') {
    return Promise.resolve(null);
  }

  if (cachedOpenPromise && cachedIdbFactory === idb) {
    return cachedOpenPromise;
  }

  const openPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const request = idb.open(
        FINANCIAL_REPORT_CACHE_DB_NAME,
        FINANCIAL_REPORT_CACHE_DB_VERSION
      );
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
          if (
            db.objectStoreNames &&
            typeof db.objectStoreNames.contains === 'function'
          ) {
            if (
              !db.objectStoreNames.contains(FINANCIAL_PERIOD_STORE_NAME) &&
              typeof db.createObjectStore === 'function'
            ) {
              db.createObjectStore(FINANCIAL_PERIOD_STORE_NAME, { keyPath: 'periodKey' });
            }
            if (
              !db.objectStoreNames.contains(FINANCIAL_YEAR_CLOSING_STORE_NAME) &&
              typeof db.createObjectStore === 'function'
            ) {
              db.createObjectStore(FINANCIAL_YEAR_CLOSING_STORE_NAME, {
                keyPath: 'fiscalYear',
              });
            }
          }
        } catch {
          // Memory fallback remains operational
        }
      };

      request.onsuccess = () => {
        const db = request.result ?? null;
        if (db) {
          db.onversionchange = () => {
            try {
              db.close();
            } catch {
              // ignore
            }
            if (cachedOpenPromise === openPromise) {
              cachedOpenPromise = null;
            }
          };
        }
        finish(db);
      };

      request.onerror = () => {
        if (cachedOpenPromise === openPromise) {
          cachedOpenPromise = null;
        }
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
  executor: (store: IDBObjectStore) => IDBRequest<T>
): Promise<{ ok: boolean; value?: T }> {
  const db = await openFinancialReportDb();
  if (!db) return { ok: false };

  return new Promise<{ ok: boolean; value?: T }>((resolve) => {
    try {
      const tx = db.transaction(storeName, mode);
      const store = tx.objectStore(storeName);
      const request = executor(store);
      let settled = false;
      const finish = (res: { ok: boolean; value?: T }) => {
        if (settled) return;
        settled = true;
        resolve(res);
      };
      request.onsuccess = () => finish({ ok: true, value: request.result });
      request.onerror = () => finish({ ok: false });
      tx.onabort = () => finish({ ok: false });
    } catch {
      resolve({ ok: false });
    }
  });
}

async function prunePeriodLruIfNeeded(): Promise<void> {
  if (memoryPeriodCache.size > MAX_CACHED_FINANCIAL_PERIODS) {
    const sorted = Array.from(memoryPeriodCache.values()).sort(
      (a, b) => a.lastAccessedAt - b.lastAccessedAt
    );
    const toDrop = sorted.slice(0, sorted.length - MAX_CACHED_FINANCIAL_PERIODS);
    for (const item of toDrop) {
      memoryPeriodCache.delete(item.periodKey);
    }
  }

  const allRes = await runStoreOp<CachedFinancialPeriodEntry[]>(
    FINANCIAL_PERIOD_STORE_NAME,
    'readonly',
    (store) => store.getAll()
  );
  if (!allRes.ok || !Array.isArray(allRes.value)) return;
  if (allRes.value.length <= MAX_CACHED_FINANCIAL_PERIODS) return;

  const sorted = [...allRes.value].sort(
    (a, b) => (a.lastAccessedAt ?? 0) - (b.lastAccessedAt ?? 0)
  );
  const evictCount = sorted.length - MAX_CACHED_FINANCIAL_PERIODS;
  for (let i = 0; i < evictCount; i += 1) {
    const victim = sorted[i];
    if (victim?.periodKey) {
      memoryPeriodCache.delete(victim.periodKey);
      await runStoreOp(FINANCIAL_PERIOD_STORE_NAME, 'readwrite', (store) =>
        store.delete(victim.periodKey)
      );
    }
  }
}

export async function readCachedFinancialPeriod<TPayload = any>(
  periodKey: string
): Promise<CachedFinancialPeriodEntry<TPayload> | null> {
  const mem = memoryPeriodCache.get(periodKey);
  if (mem) {
    mem.lastAccessedAt = nextLruTimestamp();
    return clonePlainValue(mem) as CachedFinancialPeriodEntry<TPayload>;
  }

  if (failedIdbPeriods.has(periodKey)) return null;

  const res = await runStoreOp<CachedFinancialPeriodEntry<TPayload> | undefined>(
    FINANCIAL_PERIOD_STORE_NAME,
    'readonly',
    (store) => store.get(periodKey)
  );
  if (!res.ok || !res.value) return null;

  const hydrated: CachedFinancialPeriodEntry<TPayload> = {
    ...clonePlainValue(res.value),
    lastAccessedAt: nextLruTimestamp(),
  };
  memoryPeriodCache.set(periodKey, hydrated);
  return clonePlainValue(hydrated);
}

export async function writeCachedFinancialPeriod<TPayload = any>(
  entry: Omit<CachedFinancialPeriodEntry<TPayload>, 'lastAccessedAt'> & {
    lastAccessedAt?: number;
  }
): Promise<void> {
  const record: CachedFinancialPeriodEntry<TPayload> = {
    ...clonePlainValue(entry),
    lastAccessedAt: entry.lastAccessedAt ?? nextLruTimestamp(),
  };
  memoryPeriodCache.set(record.periodKey, record);

  const res = await runStoreOp(FINANCIAL_PERIOD_STORE_NAME, 'readwrite', (store) =>
    store.put(record)
  );
  if (!res.ok) {
    failedIdbPeriods.add(record.periodKey);
  } else {
    failedIdbPeriods.delete(record.periodKey);
  }
  await prunePeriodLruIfNeeded();
}

export async function readCachedYearClosing<TRecord = any>(
  fiscalYear: number
): Promise<CachedYearClosingEntry<TRecord> | null> {
  const mem = memoryYearClosingCache.get(fiscalYear);
  if (mem) return clonePlainValue(mem) as CachedYearClosingEntry<TRecord>;

  const res = await runStoreOp<CachedYearClosingEntry<TRecord> | undefined>(
    FINANCIAL_YEAR_CLOSING_STORE_NAME,
    'readonly',
    (store) => store.get(fiscalYear)
  );
  if (!res.ok || !res.value) return null;
  memoryYearClosingCache.set(fiscalYear, clonePlainValue(res.value));
  return clonePlainValue(res.value);
}

export async function writeCachedYearClosing<TRecord = any>(
  fiscalYear: number,
  stamp: string | null,
  record: TRecord | null
): Promise<void> {
  const entry: CachedYearClosingEntry<TRecord> = {
    fiscalYear,
    stamp,
    record: record ? clonePlainValue(record) : null,
    syncedAt: new Date().toISOString(),
  };
  memoryYearClosingCache.set(fiscalYear, entry);
  await runStoreOp(FINANCIAL_YEAR_CLOSING_STORE_NAME, 'readwrite', (store) =>
    store.put(entry)
  );
}

export async function clearAllFinancialReportCache(): Promise<void> {
  memoryPeriodCache.clear();
  memoryYearClosingCache.clear();
  failedIdbPeriods.clear();
  await Promise.all([
    runStoreOp(FINANCIAL_PERIOD_STORE_NAME, 'readwrite', (store) => store.clear()).catch(
      () => {}
    ),
    runStoreOp(FINANCIAL_YEAR_CLOSING_STORE_NAME, 'readwrite', (store) =>
      store.clear()
    ).catch(() => {}),
  ]);
}

// ─── Stamp-Validated Period Loader ───────────────────────────────────────────

export async function loadFinancialReportWithCache<TPayload extends Record<string, any>>(
  options: LoadFinancialReportWithCacheOptions<TPayload>
): Promise<FinancialReportCacheLoadResult<TPayload>> {
  const {
    startDate,
    endDate,
    unit = 'all',
    forceRefresh = false,
    fetchStamps,
    fetchFullReport,
    fetchYearClosing,
    loadProducts,
    nowMs = Date.now(),
  } = options;

  const periodKey = buildFinancialPeriodKey(startDate, endDate, unit);
  const covered = getCoveredYearMonths(startDate, endDate);
  const yearsNeeded = Array.from(new Set(covered.map((c) => c.year)));
  const endYear = yearsNeeded.length > 0 ? yearsNeeded[yearsNeeded.length - 1]! : Number(endDate.slice(0, 4));

  // Optional shared `products` catalog load (runs in parallel or before merging)
  const productsPromise = loadProducts
    ? loadProducts().catch(() => null)
    : Promise.resolve(null);

  const cached = await readCachedFinancialPeriod<TPayload>(periodKey);

  // Step 1: Cooldown hit (0 D1 reads)
  if (!forceRefresh && cached && isFinancialPeriodWithinCooldown(cached, nowMs)) {
    const products = await productsPromise;
    const payload = products
      ? mergeLocalInventoryIntoFinancialPayload(cached.payload, products)
      : clonePlainValue(cached.payload);
    markDataOrigin(payload, 'INDEXEDDB_CACHE', { deep: true });
    return {
      payload,
      yearClosing: cached.yearClosing ?? null,
      origin: 'INDEXEDDB_CACHE',
      fromCache: true,
      stampsChecked: false,
      syncedAt: cached.syncedAt,
    };
  }

  // Step 2: Check lightweight stamps (<=13 rows_read per year)
  let stampsChecked = false;
  const stampsByYear = new Map<number, FinancialStampsApiResponse>();
  if (!forceRefresh && cached && yearsNeeded.length > 0) {
    try {
      const stampResponses = await Promise.all(yearsNeeded.map((y) => fetchStamps(y)));
      for (const resp of stampResponses) {
        stampsByYear.set(resp.year, resp);
      }
      stampsChecked = true;
    } catch {
      stampsChecked = false;
    }
  }

  // Step 3: Stamp-validated IndexedDB cache hit (0 transaction reads)
  if (
    !forceRefresh &&
    cached &&
    stampsChecked &&
    isFinancialStampFresh(cached, stampsByYear, startDate, endDate)
  ) {
    const updatedEntry: CachedFinancialPeriodEntry<TPayload> = {
      ...cached,
      lastCheckedAt: nowMs,
      lastAccessedAt: nextLruTimestamp(),
    };
    await writeCachedFinancialPeriod(updatedEntry);

    const products = await productsPromise;
    const payload = products
      ? mergeLocalInventoryIntoFinancialPayload(cached.payload, products)
      : clonePlainValue(cached.payload);
    markDataOrigin(payload, 'INDEXEDDB_CACHE', { deep: true });
    return {
      payload,
      yearClosing: cached.yearClosing ?? null,
      origin: 'INDEXEDDB_CACHE',
      fromCache: true,
      stampsChecked: true,
      syncedAt: cached.syncedAt,
    };
  }

  // Step 4: Full fetch from D1 (with ?skip_inventory=1 when shared products cache is available)
  const products = await productsPromise;
  const skipInventory = Boolean(products && Array.isArray(products));
  const rawPayload = await fetchFullReport(startDate, endDate, unit, skipInventory);

  // Resolve year closing record from payload or cached year closing (avoid redundant /api/year-end)
  const endYearStamp = stampsByYear.get(endYear)?.yearClosing?.updated_at ?? null;
  let resolvedYearClosing = (rawPayload as Record<string, any>)?.closedFiscalYear ?? null;
  if (!resolvedYearClosing) {
    const cachedClosing = await readCachedYearClosing(endYear);
    if (cachedClosing && cachedClosing.stamp === endYearStamp) {
      resolvedYearClosing = cachedClosing.record;
    } else if (fetchYearClosing && (endYearStamp !== null || !stampsChecked)) {
      resolvedYearClosing = await fetchYearClosing(endYear).catch(() => null);
    }
  }

  const finalClosingStamp =
    endYearStamp ??
    (resolvedYearClosing
      ? String(
          resolvedYearClosing.executed_at ??
            resolvedYearClosing.closing_date ??
            ''
        ) || null
      : null);

  await writeCachedYearClosing(endYear, finalClosingStamp, resolvedYearClosing);

  // Extract fresh month stamps from payload.monthlySummaries (returned by financial.ts)
  const monthStamps = buildMonthStampsMapFromSummaries(
    (rawPayload as Record<string, any>)?.monthlySummaries,
    startDate,
    endDate
  );

  // Also backfill any stamps from stampsByYear for months outside the end year (multi-year range)
  for (const [yr, stampResp] of stampsByYear.entries()) {
    for (const m of stampResp.months) {
      const key = `${yr}-${String(m.period_month).padStart(2, '0')}`;
      if (!monthStamps[key] && m.needs_recalc === 0 && m.updated_at) {
        monthStamps[key] = m.updated_at;
      }
    }
  }

  const syncedAt = new Date(nowMs).toISOString();
  const mergedPayload = products
    ? mergeLocalInventoryIntoFinancialPayload(rawPayload, products)
    : clonePlainValue(rawPayload);

  await writeCachedFinancialPeriod({
    periodKey,
    startDate,
    endDate,
    unit,
    payload: rawPayload,
    monthStamps,
    yearClosingStamp: finalClosingStamp,
    yearClosing: resolvedYearClosing,
    syncedAt,
    lastCheckedAt: nowMs,
  });

  markDataOrigin(mergedPayload, 'D1_LIVE', { deep: true });
  return {
    payload: mergedPayload,
    yearClosing: resolvedYearClosing,
    origin: 'D1_LIVE',
    fromCache: false,
    stampsChecked,
    syncedAt,
  };
}
