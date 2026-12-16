import { markDataOrigin, peekDataOrigin, type DataOrigin } from './dataOrigin';

export const RETAIL_REPORT_CACHE_DB_NAME = 'siskop_retail_report_cache_v1';
export const RETAIL_REPORT_CACHE_DB_VERSION = 1;
export const RETAIL_PERIOD_STORE_NAME = 'period_eod';
export const RETAIL_RECEIPT_STORE_NAME = 'receipt_details';
export const RETAIL_REPORT_COOLDOWN_MS = 15_000;
export const MAX_CACHED_RETAIL_PERIODS = 12;
export const MAX_CACHED_RECEIPTS = 100;

export interface CachedRetailPeriodEntry<TTx = any, TShift = any, TFast = any> {
  periodKey: string;
  startDate: string;
  endDate: string;
  cashierId: string;
  transactions: TTx[];
  shifts: TShift[];
  lastSalesCreatedAt: string | null;
  syncedAt: string;
  lastCheckedAt: number;
  lastAccessedAt: number;
  fastMoving?: TFast[] | null;
  fastMovingSyncedAt?: string | null;
  fastMovingCheckedAt?: number | null;
}

export type WriteCachedRetailPeriodInput<TTx = any, TShift = any, TFast = any> = Omit<
  CachedRetailPeriodEntry<TTx, TShift, TFast>,
  'lastAccessedAt'
> & {
  lastAccessedAt?: number;
};

export interface CachedReceiptEntry<T = any> {
  storageKey: string;
  saleId: string;
  receipt: T;
  cachedAt: string;
  lastAccessedAt: number;
}

export interface MergeRetailPeriodDeltaInput<TTx = any, TShift = any, TFast = any> {
  existing: CachedRetailPeriodEntry<TTx, TShift, TFast>;
  deltaTransactions: TTx[];
  deltaShifts: TShift[];
  serverMaxCreatedAt?: string | null;
  serverNow?: string | null;
}

export interface PatchRetailCheckoutInput {
  saleId: string;
  saleNumber: string;
  transactionDate: string;
  cashierId?: string | null;
  cashierName?: string | null;
  memberId?: string | null;
  memberName?: string | null;
  memberNrp?: string | null;
  shiftId?: string | null;
  subtotal: number;
  discount: number;
  totalAmount: number;
  paidCash: number;
  paidDeposit: number;
  paidCredit: number;
  paymentScheme: string;
  createdAt?: string | null;
  totalCogs?: number;
  grossProfit?: number;
}

export interface InvalidateRetailPeriodsScope {
  minDate?: string;
  maxDate?: string;
  dates?: string[];
}

const memoryPeriodCache = new Map<string, CachedRetailPeriodEntry<any, any, any>>();
const memoryReceiptCache = new Map<string, CachedReceiptEntry<any>>();
const failedIdbPeriods = new Set<string>();
const failedIdbReceipts = new Set<string>();

let cachedIdbFactory: IDBFactory | null = null;
let cachedOpenPromise: Promise<IDBDatabase | null> | null = null;
let lastLruTimestamp = 0;

function nextLruTimestamp(): number {
  const now = Date.now();
  lastLruTimestamp = now > lastLruTimestamp ? now : lastLruTimestamp + 1;
  return lastLruTimestamp;
}

function normalizeYmd(value?: string | null): string {
  const trimmed = String(value ?? '').trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? trimmed : '';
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

function cloneWithOrigin<T>(value: T, fallbackOrigin?: DataOrigin): T {
  const origin = peekDataOrigin(value) ?? fallbackOrigin;
  const cloned = clonePlainValue(value);
  if (origin) {
    markDataOrigin(cloned, origin, { deep: true });
  }
  return cloned;
}

function cloneEntryForStorage<TTx, TShift, TFast>(
  entry: CachedRetailPeriodEntry<TTx, TShift, TFast>
): CachedRetailPeriodEntry<TTx, TShift, TFast> {
  return {
    periodKey: entry.periodKey,
    startDate: entry.startDate,
    endDate: entry.endDate,
    cashierId: entry.cashierId,
    transactions: Array.isArray(entry.transactions)
      ? entry.transactions.map((tx) => clonePlainValue(tx))
      : [],
    shifts: Array.isArray(entry.shifts) ? entry.shifts.map((s) => clonePlainValue(s)) : [],
    lastSalesCreatedAt: entry.lastSalesCreatedAt ?? null,
    syncedAt: entry.syncedAt,
    lastCheckedAt: entry.lastCheckedAt,
    lastAccessedAt: entry.lastAccessedAt,
    ...(entry.fastMoving !== undefined
      ? {
          fastMoving: Array.isArray(entry.fastMoving)
            ? entry.fastMoving.map((f) => clonePlainValue(f))
            : null,
        }
      : {}),
    ...(entry.fastMovingSyncedAt !== undefined
      ? { fastMovingSyncedAt: entry.fastMovingSyncedAt }
      : {}),
    ...(entry.fastMovingCheckedAt !== undefined
      ? { fastMovingCheckedAt: entry.fastMovingCheckedAt }
      : {}),
  };
}

function cloneEntryForMemory<TTx, TShift, TFast>(
  entry: CachedRetailPeriodEntry<TTx, TShift, TFast>
): CachedRetailPeriodEntry<TTx, TShift, TFast> {
  return {
    periodKey: entry.periodKey,
    startDate: entry.startDate,
    endDate: entry.endDate,
    cashierId: entry.cashierId,
    transactions: Array.isArray(entry.transactions)
      ? entry.transactions.map((tx) => cloneWithOrigin(tx))
      : [],
    shifts: Array.isArray(entry.shifts) ? entry.shifts.map((s) => cloneWithOrigin(s)) : [],
    lastSalesCreatedAt: entry.lastSalesCreatedAt ?? null,
    syncedAt: entry.syncedAt,
    lastCheckedAt: entry.lastCheckedAt,
    lastAccessedAt: entry.lastAccessedAt,
    ...(entry.fastMoving !== undefined
      ? {
          fastMoving: Array.isArray(entry.fastMoving)
            ? entry.fastMoving.map((f) => cloneWithOrigin(f))
            : null,
        }
      : {}),
    ...(entry.fastMovingSyncedAt !== undefined
      ? { fastMovingSyncedAt: entry.fastMovingSyncedAt }
      : {}),
    ...(entry.fastMovingCheckedAt !== undefined
      ? { fastMovingCheckedAt: entry.fastMovingCheckedAt }
      : {}),
  };
}

/**
 * Returns today's date in Asia/Jakarta (WIB, UTC+7) formatted as YYYY-MM-DD.
 */
export function getTodayJakartaYmd(now = new Date()): string {
  try {
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Jakarta',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    const parts = formatter.formatToParts(now);
    const year = parts.find((p) => p.type === 'year')?.value;
    const month = parts.find((p) => p.type === 'month')?.value;
    const day = parts.find((p) => p.type === 'day')?.value;
    if (year && month && day) {
      const candidate = `${year}-${month}-${day}`;
      if (/^\d{4}-\d{2}-\d{2}$/.test(candidate)) {
        return candidate;
      }
    }
    const formatted = formatter.format(now);
    if (/^\d{4}-\d{2}-\d{2}$/.test(formatted)) {
      return formatted;
    }
  } catch {
    // Fallback to fixed UTC+7 arithmetic when Intl timezone data is unavailable
  }
  const wibDate = new Date(now.getTime() + 7 * 60 * 60 * 1000);
  return wibDate.toISOString().slice(0, 10);
}

/**
 * Converts a YYYY-MM-DD or ISO timestamp string into Jakarta (WIB) YYYY-MM-DD.
 */
export function toJakartaYmdFromIso(isoOrYmd?: string | null): string | null {
  const raw = String(isoOrYmd ?? '').trim();
  if (!raw) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    return raw;
  }
  const ms = Date.parse(raw);
  if (Number.isNaN(ms)) {
    const prefix = raw.slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(prefix) ? prefix : null;
  }
  return getTodayJakartaYmd(new Date(ms));
}

export function isHistoricalRetailPeriod(
  endDate: string,
  todayYmd = getTodayJakartaYmd()
): boolean {
  const normalizedEnd = normalizeYmd(endDate);
  const normalizedToday = normalizeYmd(todayYmd);
  if (!normalizedEnd || !normalizedToday) {
    return false;
  }
  return normalizedEnd < normalizedToday;
}

export function buildRetailPeriodKey(
  startDate: string,
  endDate: string,
  cashierId?: string
): string {
  const normalizedCashier =
    cashierId && cashierId.trim() && cashierId.trim() !== 'all' ? cashierId.trim() : 'all';
  return `${startDate}__${endDate}__${normalizedCashier}`;
}

export function buildReceiptCacheKey(saleId: string): string {
  return `sale_receipt:${String(saleId ?? '').trim()}`;
}

export function computeMaxCreatedAt(
  rows: ReadonlyArray<{ created_at?: string | null }>
): string | null {
  let maxVal: string | null = null;
  for (const row of rows) {
    const ts = typeof row?.created_at === 'string' ? row.created_at.trim() : '';
    if (!ts) continue;
    if (maxVal === null || ts > maxVal) {
      maxVal = ts;
    }
  }
  return maxVal;
}

export function computeSaleCashPortion(sale: {
  total_amount?: number | null;
  paid_cash?: number | null;
  paid_deposit?: number | null;
  paid_credit?: number | null;
  payment_scheme?: string | null;
}): number {
  const depositVal = Math.max(0, Number(sale?.paid_deposit ?? 0) || 0);
  const creditVal = Math.max(0, Number(sale?.paid_credit ?? 0) || 0);
  const paidCashRaw = Math.max(0, Number(sale?.paid_cash ?? 0) || 0);
  const totalAmount = Math.max(
    0,
    Number(sale?.total_amount ?? paidCashRaw + depositVal + creditVal) || 0
  );
  const maxCashPortion = Math.max(0, totalAmount - (depositVal + creditVal));

  if (paidCashRaw > 0) {
    return Math.min(paidCashRaw, maxCashPortion);
  }
  if (depositVal === 0 && creditVal === 0 && sale?.payment_scheme === 'cash') {
    return totalAmount;
  }
  return 0;
}

function openRetailReportDatabase(): Promise<IDBDatabase | null> {
  const idb = typeof globalThis !== 'undefined' ? globalThis.indexedDB : undefined;
  if (!idb || typeof idb.open !== 'function') {
    return Promise.resolve(null);
  }

  if (cachedOpenPromise && cachedIdbFactory === idb) {
    return cachedOpenPromise;
  }

  const openPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const request = idb.open(RETAIL_REPORT_CACHE_DB_NAME, RETAIL_REPORT_CACHE_DB_VERSION);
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
          const hasPeriodStore =
            db.objectStoreNames && typeof db.objectStoreNames.contains === 'function'
              ? db.objectStoreNames.contains(RETAIL_PERIOD_STORE_NAME)
              : false;
          if (!hasPeriodStore && typeof db.createObjectStore === 'function') {
            db.createObjectStore(RETAIL_PERIOD_STORE_NAME, { keyPath: 'periodKey' });
          }

          const hasReceiptStore =
            db.objectStoreNames && typeof db.objectStoreNames.contains === 'function'
              ? db.objectStoreNames.contains(RETAIL_RECEIPT_STORE_NAME)
              : false;
          if (!hasReceiptStore && typeof db.createObjectStore === 'function') {
            db.createObjectStore(RETAIL_RECEIPT_STORE_NAME, { keyPath: 'storageKey' });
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
  storeName: string,
  mode: IDBTransactionMode,
  exec: (store: IDBObjectStore) => IDBRequest<TResult> | undefined
): Promise<{ ok: true; result: TResult } | { ok: false }> {
  const db = await openRetailReportDatabase();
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
        !db.objectStoreNames.contains(storeName)
      ) {
        finish({ ok: false });
        return;
      }

      const tx = db.transaction(storeName, mode);
      const store = tx.objectStore(storeName);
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

async function getAllFromStore<T>(
  storeName: string,
  memoryFallback: Map<string, T>,
  keySelector: (item: T) => string
): Promise<T[]> {
  const idbOutcome = await runStoreOperation<T[]>(storeName, 'readonly', (store) =>
    typeof store.getAll === 'function' ? store.getAll() : undefined
  );

  const combined = new Map<string, T>();
  for (const [k, v] of memoryFallback.entries()) {
    combined.set(k, v);
  }

  if (idbOutcome.ok && Array.isArray(idbOutcome.result)) {
    for (const item of idbOutcome.result) {
      if (item && typeof item === 'object') {
        const key = keySelector(item);
        if (key) {
          combined.set(key, item);
        }
      }
    }
  }

  return Array.from(combined.values());
}

async function evictLruEntries<T extends { lastAccessedAt?: number }>(
  storeName: string,
  memoryMap: Map<string, T>,
  maxCount: number,
  keySelector: (item: T) => string
): Promise<void> {
  const entries = await getAllFromStore(storeName, memoryMap, keySelector);
  if (entries.length <= maxCount) {
    return;
  }

  const sorted = [...entries].sort(
    (a, b) => (Number(a.lastAccessedAt ?? 0) || 0) - (Number(b.lastAccessedAt ?? 0) || 0)
  );
  const toEvict = sorted.slice(0, entries.length - maxCount);
  for (const item of toEvict) {
    const key = keySelector(item);
    if (!key) continue;
    memoryMap.delete(key);
    await runStoreOperation(storeName, 'readwrite', (store) => store.delete(key));
  }
}

export async function readCachedRetailPeriod<TTx = any, TShift = any, TFast = any>(
  periodKey: string
): Promise<CachedRetailPeriodEntry<TTx, TShift, TFast> | null> {
  const idbOutcome = await runStoreOperation<
    CachedRetailPeriodEntry<TTx, TShift, TFast> | undefined
  >(RETAIL_PERIOD_STORE_NAME, 'readonly', (store) => store.get(periodKey));

  let found: CachedRetailPeriodEntry<TTx, TShift, TFast> | null = null;
  let fromIdb = false;

  if (idbOutcome.ok) {
    const entry = idbOutcome.result;
    if (entry && typeof entry === 'object' && Array.isArray(entry.transactions)) {
      found = entry;
      fromIdb = true;
      failedIdbPeriods.delete(periodKey);
    } else if (!failedIdbPeriods.has(periodKey)) {
      memoryPeriodCache.delete(periodKey);
      return null;
    }
  }

  const memoryEntry = memoryPeriodCache.get(periodKey) as
    | CachedRetailPeriodEntry<TTx, TShift, TFast>
    | undefined;

  if (!found && memoryEntry) {
    found = memoryEntry;
  } else if (found && memoryEntry && memoryEntry.lastAccessedAt >= found.lastAccessedAt) {
    // Preserve WeakMap origins attached to in-memory rows (e.g. immediately after checkout patch)
    found = memoryEntry;
  }

  if (!found) {
    return null;
  }

  const touchedAt = nextLruTimestamp();
  const updatedMemory: CachedRetailPeriodEntry<TTx, TShift, TFast> = {
    ...cloneEntryForMemory(found),
    lastAccessedAt: touchedAt,
  };
  memoryPeriodCache.set(periodKey, updatedMemory);

  if (fromIdb || idbOutcome.ok) {
    const updatedStorage = cloneEntryForStorage(updatedMemory);
    const putOutcome = await runStoreOperation(RETAIL_PERIOD_STORE_NAME, 'readwrite', (store) =>
      store.put(updatedStorage)
    );
    if (!putOutcome.ok) {
      failedIdbPeriods.add(periodKey);
    }
  }

  return cloneEntryForMemory(updatedMemory);
}

export async function writeCachedRetailPeriod<TTx = any, TShift = any, TFast = any>(
  entry: WriteCachedRetailPeriodInput<TTx, TShift, TFast>
): Promise<CachedRetailPeriodEntry<TTx, TShift, TFast>> {
  const lastAccessedAt =
    typeof entry.lastAccessedAt === 'number' && Number.isFinite(entry.lastAccessedAt)
      ? entry.lastAccessedAt
      : nextLruTimestamp();

  const normalized: CachedRetailPeriodEntry<TTx, TShift, TFast> = {
    ...entry,
    lastAccessedAt,
  };

  const memoryCopy = cloneEntryForMemory(normalized);
  memoryPeriodCache.set(normalized.periodKey, memoryCopy);

  const storageCopy = cloneEntryForStorage(normalized);
  const idbOutcome = await runStoreOperation(RETAIL_PERIOD_STORE_NAME, 'readwrite', (store) =>
    store.put(storageCopy)
  );

  if (idbOutcome.ok) {
    failedIdbPeriods.delete(normalized.periodKey);
  } else {
    failedIdbPeriods.add(normalized.periodKey);
  }

  await evictLruEntries(
    RETAIL_PERIOD_STORE_NAME,
    memoryPeriodCache,
    MAX_CACHED_RETAIL_PERIODS,
    (item) => item.periodKey
  );

  return normalized;
}

export async function readCachedReceiptDetail<T = any>(saleId: string): Promise<T | null> {
  const trimmedId = String(saleId ?? '').trim();
  if (!trimmedId) return null;
  const storageKey = buildReceiptCacheKey(trimmedId);

  const idbOutcome = await runStoreOperation<CachedReceiptEntry<T> | undefined>(
    RETAIL_RECEIPT_STORE_NAME,
    'readonly',
    (store) => store.get(storageKey)
  );

  let found: CachedReceiptEntry<T> | null = null;
  let fromIdb = false;

  if (idbOutcome.ok) {
    const entry = idbOutcome.result;
    if (entry && typeof entry === 'object' && entry.receipt) {
      found = entry;
      fromIdb = true;
      failedIdbReceipts.delete(storageKey);
    } else if (!failedIdbReceipts.has(storageKey)) {
      memoryReceiptCache.delete(storageKey);
      return null;
    }
  }

  if (!found) {
    found = (memoryReceiptCache.get(storageKey) as CachedReceiptEntry<T> | undefined) ?? null;
  }

  if (!found || !found.receipt) {
    return null;
  }

  const touchedAt = nextLruTimestamp();
  const updatedEntry: CachedReceiptEntry<T> = {
    storageKey,
    saleId: trimmedId,
    receipt: clonePlainValue(found.receipt),
    cachedAt: found.cachedAt,
    lastAccessedAt: touchedAt,
  };
  memoryReceiptCache.set(storageKey, updatedEntry);

  if (fromIdb || idbOutcome.ok) {
    const putOutcome = await runStoreOperation(RETAIL_RECEIPT_STORE_NAME, 'readwrite', (store) =>
      store.put({
        ...updatedEntry,
        receipt: clonePlainValue(updatedEntry.receipt),
      })
    );
    if (!putOutcome.ok) {
      failedIdbReceipts.add(storageKey);
    }
  }

  const resultReceipt = clonePlainValue(updatedEntry.receipt);
  markDataOrigin(resultReceipt, 'INDEXEDDB_CACHE', { deep: true });
  return resultReceipt;
}

export async function writeCachedReceiptDetail<T = any>(
  saleId: string,
  receipt: T,
  origin: DataOrigin = 'D1_LIVE'
): Promise<void> {
  const trimmedId = String(saleId ?? '').trim();
  if (!trimmedId || !receipt) return;

  const storageKey = buildReceiptCacheKey(trimmedId);
  const nowIso = new Date().toISOString();
  const touchedAt = nextLruTimestamp();

  markDataOrigin(receipt, origin, { deep: true });

  const entry: CachedReceiptEntry<T> = {
    storageKey,
    saleId: trimmedId,
    receipt: clonePlainValue(receipt),
    cachedAt: nowIso,
    lastAccessedAt: touchedAt,
  };

  memoryReceiptCache.set(storageKey, entry);

  const idbOutcome = await runStoreOperation(RETAIL_RECEIPT_STORE_NAME, 'readwrite', (store) =>
    store.put({
      ...entry,
      receipt: clonePlainValue(entry.receipt),
    })
  );

  if (idbOutcome.ok) {
    failedIdbReceipts.delete(storageKey);
  } else {
    failedIdbReceipts.add(storageKey);
  }

  await evictLruEntries(
    RETAIL_RECEIPT_STORE_NAME,
    memoryReceiptCache,
    MAX_CACHED_RECEIPTS,
    (item) => item.storageKey
  );
}

/**
 * Recomputes live sales aggregates for open shifts from merged transactions.
 */
export function recomputeOpenShiftLiveSales<
  TShift extends Record<string, any>,
  TTx extends Record<string, any>,
>(
  shifts: ReadonlyArray<TShift>,
  transactions: ReadonlyArray<TTx>,
  periodRange?: { startDate: string; endDate: string }
): TShift[] {
  if (!shifts || shifts.length === 0) return [];

  const aggMap = new Map<
    string,
    { cash: number; deposit: number; credit: number; total: number; count: number }
  >();

  for (const tx of transactions || []) {
    if (!tx || !tx.shift_id) continue;
    const status = String(tx.sale_status ?? 'completed').toLowerCase();
    if (status === 'cancelled' || status === 'parked') continue;

    const cur = aggMap.get(tx.shift_id) ?? {
      cash: 0,
      deposit: 0,
      credit: 0,
      total: 0,
      count: 0,
    };

    const cashVal = computeSaleCashPortion(tx);
    const depVal = Math.max(0, Number(tx.paid_deposit ?? 0) || 0);
    const crVal = Math.max(0, Number(tx.paid_credit ?? 0) || 0);
    const totVal = Math.max(0, Number(tx.total_amount ?? 0) || 0);

    cur.cash += cashVal;
    cur.deposit += depVal;
    cur.credit += crVal;
    cur.total += totVal;
    if (cashVal > 0 || totVal > 0) {
      cur.count += 1;
    }
    aggMap.set(tx.shift_id, cur);
  }

  return shifts.map((shift) => {
    const existingOrigin = peekDataOrigin(shift);
    const isOpen = String(shift.status || '').toLowerCase() === 'open' || !shift.closed_at;
    if (!isOpen) {
      return shift;
    }

    const agg = aggMap.get(shift.id);
    const initialCash = Math.max(0, Number(shift.initial_cash ?? 0) || 0);
    const existingCashSales = Math.max(0, Number(shift.cash_sales ?? 0) || 0);
    const existingDepositSales = Math.max(0, Number(shift.deposit_sales ?? 0) || 0);
    const existingCreditSales = Math.max(0, Number(shift.credit_sales ?? 0) || 0);
    const existingTotalSales = Math.max(0, Number(shift.total_sales ?? 0) || 0);
    const existingTxCount = Math.max(0, Number(shift.transaction_count ?? 0) || 0);

    const liveCash = agg?.cash ?? 0;
    const liveDeposit = agg?.deposit ?? 0;
    const liveCredit = agg?.credit ?? 0;
    const liveTotal = agg?.total ?? 0;
    const liveCount = agg?.count ?? 0;

    let openedInRange = true;
    if (periodRange?.startDate && periodRange?.endDate) {
      const openedYmd = toJakartaYmdFromIso(shift.opened_at);
      if (openedYmd) {
        openedInRange =
          openedYmd >= periodRange.startDate && openedYmd <= periodRange.endDate;
      }
    }

    const cashSales = openedInRange ? liveCash : Math.max(existingCashSales, liveCash);
    const depositSales = openedInRange
      ? liveDeposit
      : Math.max(existingDepositSales, liveDeposit);
    const creditSales = openedInRange ? liveCredit : Math.max(existingCreditSales, liveCredit);
    const nonCashSales = depositSales + creditSales;
    const totalSales = openedInRange
      ? liveTotal > 0
        ? Math.max(liveTotal, cashSales + nonCashSales)
        : cashSales + nonCashSales
      : Math.max(existingTotalSales, liveTotal, cashSales + nonCashSales);
    const transactionCount = openedInRange
      ? liveCount
      : Math.max(existingTxCount, liveCount);
    const expectedCash = initialCash + cashSales;

    const updatedShift = {
      ...shift,
      cash_sales: cashSales,
      deposit_sales: depositSales,
      credit_sales: creditSales,
      non_cash_sales: nonCashSales,
      total_sales: totalSales,
      transaction_count: transactionCount,
      expected_cash: expectedCash,
      difference: 0,
    } as TShift;

    if (existingOrigin) {
      markDataOrigin(updatedShift, existingOrigin, { deep: true });
    }
    return updatedShift;
  });
}

function hasShiftChanged(prev: Record<string, any> | undefined, next: Record<string, any>): boolean {
  if (!prev) return true;
  return (
    prev.status !== next.status ||
    (prev.closed_at ?? null) !== (next.closed_at ?? null) ||
    (Number(prev.initial_cash ?? 0) || 0) !== (Number(next.initial_cash ?? 0) || 0) ||
    (Number(prev.cash_sales ?? 0) || 0) !== (Number(next.cash_sales ?? 0) || 0) ||
    (Number(prev.deposit_sales ?? 0) || 0) !== (Number(next.deposit_sales ?? 0) || 0) ||
    (Number(prev.credit_sales ?? 0) || 0) !== (Number(next.credit_sales ?? 0) || 0) ||
    (Number(prev.total_sales ?? 0) || 0) !== (Number(next.total_sales ?? 0) || 0) ||
    (Number(prev.transaction_count ?? 0) || 0) !== (Number(next.transaction_count ?? 0) || 0) ||
    (Number(prev.expected_cash ?? 0) || 0) !== (Number(next.expected_cash ?? 0) || 0) ||
    (Number(prev.actual_cash ?? 0) || 0) !== (Number(next.actual_cash ?? 0) || 0) ||
    (Number(prev.difference ?? 0) || 0) !== (Number(next.difference ?? 0) || 0) ||
    (prev.notes ?? null) !== (next.notes ?? null)
  );
}

function sortMergedTransactions<TTx extends Record<string, any>>(transactions: TTx[]): TTx[] {
  return [...transactions].sort((a, b) => {
    const dateA = String(a?.transaction_date ?? '');
    const dateB = String(b?.transaction_date ?? '');
    if (dateA !== dateB) {
      return dateB.localeCompare(dateA);
    }
    const createdA = String(a?.created_at ?? '');
    const createdB = String(b?.created_at ?? '');
    return createdB.localeCompare(createdA);
  });
}

function sortMergedShifts<TShift extends Record<string, any>>(shifts: TShift[]): TShift[] {
  return [...shifts].sort((a, b) => {
    const openA = String(a?.opened_at ?? '');
    const openB = String(b?.opened_at ?? '');
    return openB.localeCompare(openA);
  });
}

export function mergeRetailPeriodDelta<
  TTx extends Record<string, any> = any,
  TShift extends Record<string, any> = any,
  TFast = any,
>(
  input: MergeRetailPeriodDeltaInput<TTx, TShift, TFast>
): CachedRetailPeriodEntry<TTx, TShift, TFast> {
  const { existing, deltaTransactions, deltaShifts, serverMaxCreatedAt } = input;

  const txMap = new Map<string, TTx>();
  for (let i = 0; i < (existing.transactions || []).length; i += 1) {
    const row = clonePlainValue(existing.transactions[i]);
    const key = typeof row?.id === 'string' && row.id ? row.id : `__existing_tx_${i}`;
    markDataOrigin(row, 'INDEXEDDB_CACHE', { deep: true });
    txMap.set(key, row);
  }

  for (let i = 0; i < (deltaTransactions || []).length; i += 1) {
    const row = clonePlainValue(deltaTransactions[i]);
    const key = typeof row?.id === 'string' && row.id ? row.id : `__delta_tx_${i}`;
    markDataOrigin(row, 'D1_LIVE', { deep: true });
    txMap.set(key, row);
  }

  const mergedTransactions = sortMergedTransactions(Array.from(txMap.values()));

  const existingShiftById = new Map<string, TShift>();
  const shiftMap = new Map<string, TShift>();
  for (let i = 0; i < (existing.shifts || []).length; i += 1) {
    const row = clonePlainValue(existing.shifts[i]);
    const key = typeof row?.id === 'string' && row.id ? row.id : `__existing_shift_${i}`;
    markDataOrigin(row, 'INDEXEDDB_CACHE', { deep: true });
    existingShiftById.set(key, row);
    shiftMap.set(key, row);
  }

  for (let i = 0; i < (deltaShifts || []).length; i += 1) {
    const row = clonePlainValue(deltaShifts[i]);
    const key = typeof row?.id === 'string' && row.id ? row.id : `__delta_shift_${i}`;
    const prev = existingShiftById.get(key);
    const origin: DataOrigin = hasShiftChanged(prev, row) ? 'D1_LIVE' : 'INDEXEDDB_CACHE';
    markDataOrigin(row, origin, { deep: true });
    shiftMap.set(key, row);
  }

  const sortedShifts = sortMergedShifts(Array.from(shiftMap.values()));
  const recomputedShifts = recomputeOpenShiftLiveSales(sortedShifts, mergedTransactions, {
    startDate: existing.startDate,
    endDate: existing.endDate,
  });

  let anyShiftChanged = false;
  const finalShifts = recomputedShifts.map((shift) => {
    const prev = typeof shift?.id === 'string' ? existingShiftById.get(shift.id) : undefined;
    if (hasShiftChanged(prev, shift)) {
      anyShiftChanged = true;
      markDataOrigin(shift, 'D1_LIVE', { deep: true });
    } else if (!peekDataOrigin(shift)) {
      markDataOrigin(shift, 'INDEXEDDB_CACHE', { deep: true });
    }
    return shift;
  });

  const hasNewTransactions = (deltaTransactions || []).length > 0;
  const hasAnyUpdate = hasNewTransactions || anyShiftChanged;

  const nextCursor =
    (typeof serverMaxCreatedAt === 'string' && serverMaxCreatedAt.trim()
      ? serverMaxCreatedAt.trim()
      : null) ||
    computeMaxCreatedAt(deltaTransactions || []) ||
    existing.lastSalesCreatedAt;

  const nowIso = new Date().toISOString();
  const nextSyncedAt = hasAnyUpdate ? nowIso : existing.syncedAt;

  markDataOrigin(mergedTransactions, hasNewTransactions ? 'D1_LIVE' : 'INDEXEDDB_CACHE', {
    deep: false,
  });
  markDataOrigin(finalShifts, anyShiftChanged ? 'D1_LIVE' : 'INDEXEDDB_CACHE', {
    deep: false,
  });

  return {
    periodKey: existing.periodKey,
    startDate: existing.startDate,
    endDate: existing.endDate,
    cashierId: existing.cashierId,
    transactions: mergedTransactions,
    shifts: finalShifts,
    lastSalesCreatedAt: nextCursor,
    syncedAt: nextSyncedAt,
    lastCheckedAt: Date.now(),
    lastAccessedAt: nextLruTimestamp(),
    fastMoving: hasNewTransactions ? null : existing.fastMoving ?? null,
    fastMovingSyncedAt: hasNewTransactions ? null : existing.fastMovingSyncedAt ?? null,
    fastMovingCheckedAt: hasNewTransactions ? null : existing.fastMovingCheckedAt ?? null,
  };
}

/**
 * Patches all matching cached period entries in-place after a confirmed POS checkout
 * WITHOUT advancing `lastSalesCreatedAt`, so concurrent sales on other terminals are
 * still fetched on the next delta sync.
 */
export async function patchRetailCacheAfterCheckout(
  input: PatchRetailCheckoutInput
): Promise<CachedRetailPeriodEntry[]> {
  const txDate = normalizeYmd(input.transactionDate);
  if (!txDate || !input.saleId) {
    return [];
  }

  const allEntries = await getAllFromStore(
    RETAIL_PERIOD_STORE_NAME,
    memoryPeriodCache,
    (entry) => entry.periodKey
  );

  const matchingEntries = allEntries.filter((entry) => {
    if (!entry || !entry.syncedAt) return false;
    if (entry.startDate > txDate || entry.endDate < txDate) return false;
    if (entry.cashierId === 'all') return true;
    return Boolean(input.cashierId) && entry.cashierId === input.cashierId;
  });

  if (matchingEntries.length === 0) {
    return [];
  }

  const totalAmount = Math.max(0, Number(input.totalAmount ?? 0) || 0);
  const subtotal = Math.max(0, Number(input.subtotal ?? totalAmount) || 0);
  const discount = Math.max(0, Number(input.discount ?? 0) || 0);
  const paidDeposit = Math.max(0, Number(input.paidDeposit ?? 0) || 0);
  const paidCredit = Math.max(0, Number(input.paidCredit ?? 0) || 0);
  const cashPortion = computeSaleCashPortion({
    total_amount: totalAmount,
    paid_cash: input.paidCash,
    paid_deposit: paidDeposit,
    paid_credit: paidCredit,
    payment_scheme: input.paymentScheme,
  });
  const totalCogs = Math.max(0, Number(input.totalCogs ?? 0) || 0);
  const grossProfit =
    input.grossProfit !== undefined && Number.isFinite(Number(input.grossProfit))
      ? Number(input.grossProfit)
      : totalAmount - totalCogs;
  const createdAt =
    typeof input.createdAt === 'string' && input.createdAt.trim()
      ? input.createdAt.trim()
      : new Date().toISOString();
  const cashierName = input.cashierName || 'Kasir POS';

  const patchedEntries: CachedRetailPeriodEntry[] = [];

  for (const existing of matchingEntries) {
    const newTx: Record<string, any> = {
      id: input.saleId,
      sale_number: input.saleNumber || input.saleId,
      invoice_number: input.saleNumber || input.saleId,
      member_id: input.memberId ?? null,
      cashier_id: input.cashierId ?? null,
      shift_id: input.shiftId ?? null,
      subtotal,
      discount,
      total_amount: totalAmount,
      paid_cash: cashPortion,
      paid_deposit: paidDeposit,
      paid_credit: paidCredit,
      payment_scheme: input.paymentScheme,
      sale_status: 'completed',
      transaction_date: txDate,
      period_year: Number(txDate.slice(0, 4)) || null,
      period_month: Number(txDate.slice(5, 7)) || null,
      notes: null,
      created_at: createdAt,
      completed_at: createdAt,
      cashier_name: cashierName,
      pengelola: input.cashierId ? { id: input.cashierId, nama: cashierName } : null,
      anggota: input.memberId
        ? {
            id: input.memberId,
            nomor_referensi: null,
            nrp: input.memberNrp ?? '-',
            nama: input.memberName ?? 'Anggota',
            satker: null,
          }
        : null,
      total_cogs: totalCogs,
      gross_profit: grossProfit,
    };

    const existingWithoutDup = (existing.transactions || [])
      .filter((tx) => tx?.id !== input.saleId)
      .map((tx) => {
        const cloned = clonePlainValue(tx);
        markDataOrigin(cloned, 'INDEXEDDB_CACHE', { deep: true });
        return cloned;
      });

    markDataOrigin(newTx, 'D1_LIVE', { deep: true });
    const nextTransactions = sortMergedTransactions([newTx, ...existingWithoutDup]);
    markDataOrigin(nextTransactions, 'INDEXEDDB_CACHE', { deep: false });

    const preUpdatedShifts = (existing.shifts || []).map((shift) => {
      const cloned = clonePlainValue(shift);
      const isOpen = String(cloned?.status || '').toLowerCase() === 'open' || !cloned?.closed_at;
      const isMatchingShift = Boolean(input.shiftId && cloned?.id === input.shiftId);
      if (isOpen && isMatchingShift) {
        const openedYmd = toJakartaYmdFromIso(cloned.opened_at);
        const openedBeforeStart = Boolean(openedYmd && openedYmd < existing.startDate);
        if (openedBeforeStart) {
          // Cross-day open shift carries pre-period cash_sales; increment incrementally before recompute max
          const prevCash = Math.max(0, Number(cloned.cash_sales ?? 0) || 0);
          const prevDep = Math.max(0, Number(cloned.deposit_sales ?? 0) || 0);
          const prevCred = Math.max(0, Number(cloned.credit_sales ?? 0) || 0);
          const prevTot = Math.max(0, Number(cloned.total_sales ?? 0) || 0);
          const prevCount = Math.max(0, Number(cloned.transaction_count ?? 0) || 0);
          cloned.cash_sales = prevCash + cashPortion;
          cloned.deposit_sales = prevDep + paidDeposit;
          cloned.credit_sales = prevCred + paidCredit;
          cloned.total_sales = prevTot + totalAmount;
          cloned.transaction_count = prevCount + 1;
        }
      }
      markDataOrigin(cloned, 'INDEXEDDB_CACHE', { deep: true });
      return cloned;
    });

    const recomputedShifts = recomputeOpenShiftLiveSales(preUpdatedShifts, nextTransactions, {
      startDate: existing.startDate,
      endDate: existing.endDate,
    }).map((shift) => {
      const isOpen = String(shift?.status || '').toLowerCase() === 'open' || !shift?.closed_at;
      if (isOpen && input.shiftId && shift?.id === input.shiftId) {
        markDataOrigin(shift, 'D1_LIVE', { deep: true });
      }
      return shift;
    });
    markDataOrigin(recomputedShifts, 'INDEXEDDB_CACHE', { deep: false });

    const written = await writeCachedRetailPeriod({
      periodKey: existing.periodKey,
      startDate: existing.startDate,
      endDate: existing.endDate,
      cashierId: existing.cashierId,
      transactions: nextTransactions,
      shifts: recomputedShifts,
      lastSalesCreatedAt: existing.lastSalesCreatedAt, // Strictly preserved!
      syncedAt: existing.syncedAt,
      lastCheckedAt: existing.lastCheckedAt,
      fastMoving: null,
      fastMovingSyncedAt: null,
      fastMovingCheckedAt: null,
    });

    patchedEntries.push(written);
  }

  return patchedEntries;
}

/**
 * Deletes only overlapping `period_eod` entries (or all `period_eod` entries when scope omitted),
 * always leaving `receipt_details` intact.
 */
export async function invalidateRetailReportPeriods(
  scope?: InvalidateRetailPeriodsScope
): Promise<void> {
  const minDateRaw = normalizeYmd(scope?.minDate);
  const maxDateRaw = normalizeYmd(scope?.maxDate);
  const normalizedDates = (scope?.dates ?? [])
    .map((d) => normalizeYmd(d))
    .filter(Boolean);

  const hasRange = Boolean(minDateRaw || maxDateRaw);
  const minDate = minDateRaw || maxDateRaw;
  const maxDate = maxDateRaw || minDateRaw;

  if (!hasRange && normalizedDates.length === 0) {
    memoryPeriodCache.clear();
    failedIdbPeriods.clear();
    await runStoreOperation(RETAIL_PERIOD_STORE_NAME, 'readwrite', (store) => store.clear());
    return;
  }

  const allEntries = await getAllFromStore(
    RETAIL_PERIOD_STORE_NAME,
    memoryPeriodCache,
    (entry) => entry.periodKey
  );

  for (const entry of allEntries) {
    const overlapsRange =
      hasRange && !(entry.endDate < minDate || entry.startDate > maxDate);
    const overlapsDates =
      normalizedDates.length > 0 &&
      normalizedDates.some((d) => entry.startDate <= d && d <= entry.endDate);

    if (overlapsRange || overlapsDates) {
      memoryPeriodCache.delete(entry.periodKey);
      failedIdbPeriods.delete(entry.periodKey);
      await runStoreOperation(RETAIL_PERIOD_STORE_NAME, 'readwrite', (store) =>
        store.delete(entry.periodKey)
      );
    }
  }
}

/**
 * Purges all retail report period caches and lazy receipt caches from memory and IndexedDB.
 */
export async function clearAllRetailReportCache(): Promise<void> {
  memoryPeriodCache.clear();
  memoryReceiptCache.clear();
  failedIdbPeriods.clear();
  failedIdbReceipts.clear();
  lastLruTimestamp = 0;

  try {
    await Promise.all([
      runStoreOperation(RETAIL_PERIOD_STORE_NAME, 'readwrite', (store) => store.clear()),
      runStoreOperation(RETAIL_RECEIPT_STORE_NAME, 'readwrite', (store) => store.clear()),
    ]);
  } catch {
    // Non-throwing purge
  } finally {
    cachedOpenPromise = null;
    cachedIdbFactory = null;
  }
}
