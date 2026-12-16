# Phase 120 Research: Products IndexedDB Cache & Delta Sync

**Date:** 2026-12-16
**Mode:** Research (Level 2)
**Constraints verified:**
- `writeAuditLog` is a code-level no-op (0 D1 reads/writes to `audit_logs`).
- Next D1 migration is `migrations/0019_idx_products_updated_at.sql` (apply to `--local` only, never `--remote`).

---

## 1. D1 Schema (`products`, `product_categories`, `sync_versions`)

### 1.1 `product_categories`
Defined in `migrations/0003_pos_cashflow_closing.sql:13-19`:
- `id TEXT PRIMARY KEY`
- `name TEXT NOT NULL UNIQUE`
- `description TEXT`
- `created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`
- `updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`

### 1.2 `products`
Defined in `migrations/0003_pos_cashflow_closing.sql:21-38`:
- `id TEXT PRIMARY KEY`
- `sku TEXT NOT NULL UNIQUE`
- `name TEXT NOT NULL`
- `category_id TEXT REFERENCES product_categories(id) ON DELETE SET NULL`
- `unit TEXT NOT NULL DEFAULT 'pcs'`
- `buy_price INTEGER NOT NULL DEFAULT 0`
- `sell_price INTEGER NOT NULL DEFAULT 0`
- `stock INTEGER NOT NULL DEFAULT 0`
- `min_stock_alert INTEGER NOT NULL DEFAULT 5`
- `is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1))`
- `created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`
- `updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`

**Existing Indexes on `products`:**
- `idx_products_category_id ON products (category_id)` (`migrations/0003_pos_cashflow_closing.sql:36`)
- `idx_products_name ON products (name)` (`migrations/0003_pos_cashflow_closing.sql:37`)
- `idx_products_active` was created in `0003:38` and dropped in `migrations/0009_d1_index_optimization.sql:7`
- **No index on `products(updated_at)` exists yet.** Next migration `0019_idx_products_updated_at.sql` should add `CREATE INDEX IF NOT EXISTS idx_products_updated_at ON products (updated_at);`.

**Soft-delete vs Hard-delete:**
- Schema supports soft-delete via `is_active` (`0` / `1`), and `DELETE /api/products/[id]` supports both soft-delete (`?soft=true` or `?mode=deactivate`) and hard-delete (default when no FK references in `purchase_items`/`purchase_return_items`).

### 1.3 `sync_versions`
Defined in `migrations/0014_create_sync_versions.sql:7-11`:
- `table_name TEXT PRIMARY KEY` (no secondary index)
- `version INTEGER NOT NULL DEFAULT 1`
- `updated_at TEXT NOT NULL DEFAULT (datetime('now'))`

Seeded `'products'` row in `migrations/0015_seed_products_sync_version.sql:3-4`:
- `INSERT OR IGNORE INTO sync_versions (table_name, version, updated_at) VALUES ('products', 1, datetime('now'));`

---

## 2. Backend Product Endpoints & Mutation Audit

### 2.1 `GET /api/products` (`functions/api/products/index.ts:49-194`)
- **Paginated mode** (`limit > 0`, max clamped to `500`, `index.ts:112-167`):
  - Executes 4 parallel D1 queries: `COUNT(*) ... whereSql`, `low_stock_count`, `missing_buy_price_count` (`is_active = 1 AND COALESCE(buy_price, 0) <= 0`), and `SELECT ... LEFT JOIN product_categories ... ORDER BY ... LIMIT ? OFFSET ?`.
  - Returns `{ products, total, low_stock_count, missing_buy_price_count, page, limit }`.
- **Full catalog mode** (`limit` omitted or `<= 0`, `index.ts:169-194`):
  - Executes 1 query: `SELECT ... FROM products p LEFT JOIN product_categories pc ON pc.id = p.category_id ${whereSql} ORDER BY ${orderBySql}` (no `LIMIT`).
  - Returns `{ products, total: products.length }`.
- **Current gap:** No `?since=` (delta sync) or `?all=1` query parameter exists yet.

### 2.2 `updated_at` Format Across ALL `products` Mutators
Every `INSERT` and `UPDATE` on `products` across the entire backend uses `nowIso = new Date().toISOString()` (ISO-8601 UTC with `T` and `.sssZ`, matching the DDL default `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`):

| File | Lines | `updated_at` value | Bumps `sync_versions('products')`? |
|------|-------|--------------------|------------------------------------|
| `functions/api/products/index.ts` | 236, 251 (`bulk_set_stock`), 447/470 (Excel upsert), 595/611 (single POST) | `new Date().toISOString()` | Yes (`index.ts:258, 304, 481, 623`) |
| `functions/api/products/[id].ts` | 186, 192 (PUT/PATCH), 274, 283 (soft DELETE) | `new Date().toISOString()` | Yes (`[id].ts:230, 294, 356`) |
| `functions/api/products/stock-movements.ts` | 492 (Case 1 bulk purchase/restock), 706, 712 (Case 2 adjustment/opname) | `new Date().toISOString()` | Yes (`stock-movements.ts:597, 744`) |
| `functions/api/pos/checkout.ts` | 634 | `new Date().toISOString()` | **No** (intentional Phase 113 POS exclusion) |
| `functions/api/pos/parked-notes.ts` | 144, 378, 537 | `new Date().toISOString()` | **No** |
| `functions/api/pos/settings.ts` | 376 | `new Date().toISOString()` | Yes (`settings.ts:394`) |
| `functions/api/purchase-returns/index.ts` | 531 | `new Date().toISOString()` | Yes (`purchase-returns/index.ts:614`) |
| `functions/api/stock-opname/tasks.ts` | 534 | `new Date().toISOString()` | Yes (`tasks.ts:608`) |
| `functions/api/reports/retail/import-sales.ts` | 208, 219 | `new Date().toISOString()` | Yes (`import-sales.ts:445`) |

**CRITICAL Timestamp & Delta-Sync Pitfalls:**
1. **`sync_versions.updated_at` format mismatch:** `functions/lib/syncVersion.ts:30,33` writes `datetime('now')` (`YYYY-MM-DD HH:MM:SS`, space separator, no ms/Z), whereas `products.updated_at` uses ISO-8601 (`YYYY-MM-DDTHH:MM:SS.sssZ`). Lexicographical comparison `products.updated_at > sync_versions.updated_at` would be WRONG. Any `?since=` delta cursor MUST be an ISO-8601 string derived from `products.updated_at` (e.g., max `updated_at` of cached products or server-returned `max_updated_at`).
2. **Hard deletes are invisible to `updated_at > ?`:** `DELETE /api/products/[id]` (`[id].ts:333`) and `POST /api/products { action: 'delete_all' }` (`index.ts:297`) remove rows physically. If a client relies purely on delta sync (`updated_at > ?`), hard-deleted products will remain stale in IndexedDB unless handled (e.g., returning active IDs/count check, tombstone/soft-delete preference, or full resync when `total_count` mismatches / on delete).
3. **Category mutations do not update `products.updated_at`:** `PUT /api/products/categories` (`categories.ts:287-293`) and `DELETE /api/products/categories` (`categories.ts:340-351`, which triggers `ON DELETE SET NULL` on `products.category_id`) bump `sync_versions('products')` without updating `products.updated_at`. Delta query `WHERE p.updated_at > ?` alone would miss renamed/deleted category labels unless `pc.updated_at > ?` is included or category mutations touch `products.updated_at` / trigger full sync.
4. **POS checkout stock deductions do not bump `sync_versions('products')`:** `pos/checkout.ts:632-637` updates `products.stock` and `products.updated_at = nowIso` without bumping `sync_versions('products')`. If another terminal (e.g., `ManajemenProduk`) checks `sync_versions` only, it won't see POS checkout stock changes until either a delta check runs or a version bump occurs.

### 2.3 `DELETE /api/products/[id]` (`functions/api/products/[id].ts:252-370`)
- **Soft delete** (`?soft=true` or `?mode=deactivate`, lines 281-309): `UPDATE products SET is_active = 0, updated_at = ? WHERE id = ?`, updates `dashboard_metrics` if critical, calls `bumpSyncVersion(env.DB, 'products')`, returns `{ success: true, id, deactivated: true }` (200).
- **Hard delete** (default, lines 311-369): checks `purchase_items` and `purchase_return_items` FK counts (returns 409 if > 0), runs `DELETE FROM products WHERE id = ?`, updates `dashboard_metrics` if critical, calls `bumpSyncVersion(env.DB, 'products')`, returns `{ success: true, id, deleted: true }` (200).

### 2.4 Mutation Return Payloads & `audit_logs`
- `POST /api/products` (single, `index.ts:667`): `{ product, sync_version }` (201).
- `POST /api/products` (batch Excel upsert, `index.ts:485-493`): `{ success: true, totalCount, writtenCount, duplicateMergedCount }` (201).
- `POST /api/products` (`bulk_set_stock`, `index.ts:273`): `{ success: true, target_stock, updatedCount }` (200).
- `POST /api/products` (`delete_all`, `index.ts:318`): `{ success: true, deletedCount }` (200).
- `PUT` / `PATCH /api/products/[id]` (`[id].ts:247`): `{ product }` (200) — does **not** currently return `sync_version`.
- `POST /api/products/stock-movements`:
  - Case 1 bulk purchase/restock (`stock-movements.ts:616-626`): `{ success: true, purchase_id, invoice_number, total_cost, cash_flow_id, movements }` (201).
  - Case 2 opname/adjustment/return (`stock-movements.ts:779-800`): `{ success: true, movement, previous_stock, new_stock }` (201).
- `POST /api/pos/checkout` (`pos/checkout.ts:1011-1038`): `{ success: true, sale_id, saleId, sale_number, saleNumber, transaction_date, period_year, period_month, subtotal, discount, total_amount, paid_cash, paid_deposit, paid_credit, change, payment_scheme, shift_id, ... }` (201).
- **`audit_logs` writes:** Although `writeAuditLog` is called in `products/index.ts`, `products/[id].ts`, and `products/stock-movements.ts`, `functions/lib/audit.ts:59-64` is a bypassed no-op returning `{ written: false }` with **0 D1 SELECT & 0 D1 INSERT queries**.

---

## 3. IndexedDB Cache (`masterSyncCache.ts`) & `DataOrigin` Layer

### 3.1 `src/utils/masterSyncCache.ts`
- **IDB Schema (`masterSyncCache.ts:4-6, 208`):**
  - Database: `siskop_master_cache_v1` (version `1`)
  - Object Store: `master_tables` with `{ keyPath: 'tableName' }`
  - In-memory fallback: `memoryFallbackCache = new Map<SyncMasterTable, MasterCacheEntry<unknown>>()` (`line 136`)
- **Record Interface (`masterSyncCache.ts:124-129`):**
  ```ts
  interface MasterCacheEntry<T> {
    tableName: SyncMasterTable;
    version: number;
    data: T;
    syncedAt: string;
  }
  ```
- **Cooldown Logic (`masterSyncCache.ts:7, 139, 494-528, 569-574`):**
  - `VERSION_CHECK_COOLDOWN_MS = 15_000` (15s), tracked per `tableName` in `lastVersionCheckedAt`.
  - `loadSyncedMasterData` returns `getCachedMasterWithinCooldown` immediately when `!forceRefresh && !hasPrefetchedVersion` and elapsed `< 15_000ms`.
  - Reset per-table by `invalidateMasterCache(tableName)` (`line 684`) and globally by `clearAllMasterSyncCache()` (`line 702`).
- **`sync_versions` Checking (`masterSyncCache.ts:363-489`):**
  - `getServerSyncVersions(tables)` calls `GET /api/sync/versions?tables=...` via native `globalThis.fetch` (never `apiFetch`), deduplicates identical and subset in-flight requests, dispatches `SESSION_REPLACED_EVENT` on 401 `SESSION_REPLACED`, and fails open (`null`) on any error.
- **`patchCachedMasterData` (`masterSyncCache.ts:637-674`):**
  - Reads existing entry; returns `null` if absent.
  - Runs `updater(existing.data)`, writes back to memory + IDB.
  - If `overrideVersion > 0`, updates stored `version` and refreshes cooldown (`markMasterVersionChecked`); if omitted or `0`, preserves `existing.version` and cooldown.
  - Tags `nextData` with `'INDEXEDDB_CACHE'` via `markDataOrigin` + `setSourceOrigin`.
- **Legacy Cleanup (`masterSyncCache.ts:8, 152-172`):** removes `siskop_pos_catalog_cache_v1` from `localStorage` on `'products'` init, invalidation, and clear-all.

### 3.2 `DataOrigin` Tagging API (`src/utils/dataOrigin.ts` & `src/components/common/DataOriginScope.tsx`)
- `DataOrigin = 'D1_LIVE' | 'INDEXEDDB_CACHE' | 'VIRTUAL_COMPUTED'` (`dataOrigin.ts:1`).
- `markDataOrigin(data, origin, { deep = true, maxDepth = 4 })` (`dataOrigin.ts:33-92`): attaches origin in `WeakMap<object, DataOrigin>`. Note: `apiClient.ts:103` auto-tags all `apiFetch` JSON responses as `'D1_LIVE'`; `masterSyncCache.ts` tags cache hits and patched data as `'INDEXEDDB_CACHE'` and fresh network fetches as `'D1_LIVE'`.
- `setSourceOrigin(key, origin)` / `getSourceOrigin(key, fallback = 'D1_LIVE')` (`dataOrigin.ts:118-129`): tracks per-table origin in `sourceOriginMap`.
- `<DataOriginScope source={...} origin={...} fallback="D1_LIVE">` (`DataOriginScope.tsx:23-47`): resolves `origin ?? getDataOrigin(source, fallback)` and sets `data-origin={resolvedOrigin}`.

### 3.3 `src/utils/masterSyncCache.test.ts`
- Comprehensive unit suite covering cold/warm cache, version bumps, cooldown, IDB mock + memory fallback, `'products'` sync & `patchCachedMasterData` (lines 721-1053), and all 8 `SyncMasterTable` entries.

---

## 4. Frontend Consumers

### 4.1 `src/services/productService.ts`
- `fetchProductsPage(params)` (`lines 83-123`): calls `GET /api/products?page=...&limit=...&search=...&category_id=...&sort_by=...&sort_dir=...&missing_buy_price=1`.
- `fetchAllProductsPaged()` (`lines 134-139`): calls `GET /api/products` (unpaginated full catalog).
- `getSyncedProducts(options)` (`lines 145-169`): calls `loadSyncedMasterData({ tableName: 'products', fetcher: fetchAllProductsPaged, ... })` and normalizes rows. **Note:** `result.data.map(normalizeProductRow)` creates a new array and new row objects — verify whether `markDataOrigin` needs to be re-applied to `normalizedData` so `getDataOrigin(products)` preserves `'INDEXEDDB_CACHE'` vs `'D1_LIVE'`! (Currently `normalizeProductRow` returns `{ ...p }`, which loses the `WeakMap` tag from `result.data`!).
- `getSyncedPosCatalog(options)` (`lines 175-183`): filters `getSyncedProducts` by `p.is_active && p.stock > 0`. (Also creates a new array via `.filter()`, though `.filter()` preserves item references if items were tagged).
- Bulk/mutation helpers: `importProductsFromExcel` (`lines 191-305`, chunks of 250, calls `invalidateMasterCache('products')`), `bulkSetAllProductStock` (`lines 330-339`, calls `invalidateMasterCache('products')`), `resetAllProductStockToZero` (`lines 310-312`), `deleteAllProductsInventory` (`lines 317-325`, calls `invalidateMasterCache('products')`), `updateProductSellPriceFromPos` (`lines 345-359`, PUTs `/api/products/:id`).

### 4.2 `src/pages/admin/ManajemenProduk.tsx`
- **Data Loading (`lines 113-138`):** Currently calls `fetchProductsPage` on every change of `currentPage`, `itemsPerPage`, `debouncedSearchQuery`, `activeCategoryFilter`, `sortField`, `sortDirection`, `missingBuyPriceOnly`. Does NOT use `getSyncedProducts` / IndexedDB yet.
- **KPI / Alert Counts (`lines 76-78, 126-128, 534-546, 576-593`):**
  - `totalProducts` (filtered total for pagination)
  - `lowStockCount` (banner: `stock <= min_stock_alert`)
  - `missingBuyPriceCount` (filter button: `is_active = 1 && buy_price <= 0`)
- **DataOriginScope (`line 471`):** Hardcoded `<DataOriginScope origin="D1_LIVE">`. Should be updated to dynamic origin (e.g. `origin={getSourceOrigin('products', 'INDEXEDDB_CACHE')}` or `source={allProducts}`) once backed by IndexedDB cache.
- **Mutations:**
  - Add/Edit (`lines 249-257`): calls `addProduk` / `updateProduk` (from `koperasiService.ts:391-407`, which call `invalidateMasterCache('products')`), then `fetchProducts()`.
  - Delete (`lines 365-367`): calls `deleteProduk` (`koperasiService.ts:409-414`, calls `invalidateMasterCache('products')`), then `fetchProducts()`.
  - Excel Import (`lines 337-343`): calls `batchUpsertProducts`, `invalidateMasterCache('products')`, `fetchProducts()`.
  - Bulk Set Stock 100 / Reset Stock 0 / Delete All (`lines 420-448`): calls `bulkSetAllProductStock` / `resetAllProductStockToZero` / `deleteAllProductsInventory`, then `fetchProducts()`.
  - Export Excel / PDF (`lines 375-401`): currently calls `fetchAllProductsPaged()` directly (could reuse cached full catalog).

### 4.3 `src/pages/pos/index.tsx`
- **Initial Sync (`lines 228-242, 560`):** `loadPosInitialMasterSync` prefetches `getServerSyncVersions(['anggota', 'products'])` in 1 call, then runs `getSyncedPosCatalog({ prefetchedVersions })` and `getSyncedActiveMembers({ prefetchedVersions })` in parallel.
- **Auto-Sync (`lines 77, 305-340`):** `registerPosCatalogAutoSync` triggers background `loadProductCatalog` on `document.visibilitychange`, `window.focus`, and every `120_000ms` (`POS_CATALOG_AUTO_SYNC_INTERVAL_MS`).
- **In-Place Cache Patching:**
  - Post-checkout stock deduction (`lines 419-425, 804`): `syncLocalCatalogStock` updates React state (`activeInStockOnly: true`) and patches IDB via `patchCachedMasterData('products', (cached) => applyCatalogStockDeduction(cached, deductItems))` (keeps 0-stock items in IDB).
  - Inline price edit (`lines 1226-1229`): `patchCachedMasterData('products', (cached) => applyCatalogPriceUpdate(...))`.
  - QuickAddProductModal (`lines 1240-1248`): `patchCachedMasterData('products', (cached) => applyQuickAddProductToCatalog(cached, createdProduct), syncVersion)`.
- **DataOriginScope (`line 968`):** `<DataOriginScope source={products}>`.

### 4.4 Other Consumers of Products Data / Cache
- `src/pages/admin/ManajemenPembelian.tsx:173` and `src/pages/admin/InputReturPembelian.tsx:122`: call `getProduk()` (`koperasiService.ts:377-389`, direct uncached `GET /api/products`) and feed results to `<ProductSearchAutocomplete>`. They remain compatible as long as `GET /api/products` (without `?since=`) continues returning `{ products, total }`.
- `src/pages/admin/LaporanMutasiBarang.tsx`: fetches product list via `/api/products/mutations?mode=products` (unaffected).
- Cache invalidators (all call `invalidateMasterCache('products')`): `ManajemenKategori.tsx:146`, `koperasiService.ts:340,349,357,396,405,413`, `categoryExcelService.ts:207`, `purchaseInvoiceService.ts:138`, `purchaseReturnService.ts:454,605`, `stockOpnameService.ts:955`, `retail-report.service.ts:461`.

---

## 5. Unknowns / Open Design Questions for Planner
- **Hard-delete reconciliation in delta sync:** Because `DELETE /api/products/[id]` hard-deletes rows (and `delete_all` wipes `products`), a pure `WHERE p.updated_at > ?` delta query will not detect removed IDs. Planner must decide between: (a) returning `total_count` in delta response and falling back to full sync if `merged.length !== server_total_count`, (b) returning lightweight `active_ids` or `deleted_ids`, or (c) only using delta sync for non-delete bumps / invalidating on delete.
- **`normalizeProductRow` WeakMap origin loss:** In `src/services/productService.ts:155-157`, `result.data.map(normalizeProductRow)` creates new object clones that lose `originWeakMap` tags set by `masterSyncCache.ts`. Re-marking `normalizedData` with `markDataOrigin(normalizedData, result.source === 'cache' ? 'INDEXEDDB_CACHE' : 'D1_LIVE', { deep: true })` should be considered so `<DataOriginScope source={products}>` accurately reflects cache vs live.
