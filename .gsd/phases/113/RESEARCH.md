# Phase 113 Research — Products Master Sync Cache & POS Catalog Migration

> Conducted in `research` mode (Level 2). Every claim is sourced from the codebase with `file:line`.

---

## Q1. Migration Numbering, `syncVersion.ts`, and `/api/sync/versions`

### Highest Migration
- Highest migration file in `migrations/`: **`migrations/0014_create_sync_versions.sql`** (`migrations/0014_create_sync_versions.sql:1-17`).
- Exact next migration filename: **`migrations/0015_seed_products_sync_version.sql`**.
- `0014_create_sync_versions.sql` creates `sync_versions (table_name TEXT PRIMARY KEY, version INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL DEFAULT (datetime('now')))` without secondary indexes and seeds `('anggota', 1)`, `('deposit_types', 1)`, `('loan_types', 1)` using `INSERT OR IGNORE` (`migrations/0014_create_sync_versions.sql:7-17`). Migration `0015` should follow the same idempotent pattern: `INSERT OR IGNORE INTO sync_versions (table_name, version) VALUES ('products', 1);`.

### `syncVersion.ts` Exact Path & Contents
- Exact path: **`functions/lib/syncVersion.ts`** (not `functions/_lib/syncVersion.ts`).
- Whitelist & types (`functions/lib/syncVersion.ts:6-14`):
  - `export type SyncMasterTable = 'anggota' | 'deposit_types' | 'loan_types';` (`:6`)
  - `export const ALLOWED_SYNC_TABLES: readonly SyncMasterTable[] = ['anggota', 'deposit_types', 'loan_types'] as const;` (`:8-12`)
  - `ALLOWED_SYNC_TABLE_SET` (`:14`)
- Helpers:
  - `isAllowedSyncTable(value: string)` (`:25-27`)
  - `parseSyncTablesParam(rawParam: string | null)` (`:33-60`) — returns all `ALLOWED_SYNC_TABLES` when null/blank, or deduplicated valid tables in request order.
  - `bumpSyncVersionStmt(db, tableName)` (`:66-74`) — prepared statement using `INSERT INTO sync_versions ... ON CONFLICT(table_name) DO UPDATE SET version = sync_versions.version + 1, updated_at = datetime('now')` (`:16-20`). Throws if table is not whitelisted.
  - `bumpSyncVersion(db, tableName)` (`:80-89`) — executes `bumpSyncVersionStmt(...).run()` inside `try/catch` (non-throwing, logs `console.warn`).

### `functions/api/sync/versions.ts`
- Exact path: **`functions/api/sync/versions.ts`** (`:1-59`).
- Auth guard: returns `401` if `!context.data.user` (`:21-23`).
- Table parsing: calls `parseSyncTablesParam(url.searchParams.get('tables'))`; returns `400` if explicit input yielded 0 valid tables (`:26-30`).
- Query: single read-only `SELECT table_name, version, updated_at FROM sync_versions WHERE table_name IN (...)` (`:32-37`).
- Response: `{ versions, updatedAt }` with `200` and `Cache-Control: no-store` (`:39-58`). Missing DB rows default to `version: 0, updatedAt: ''` (`:41-44`). Adding `'products'` to `ALLOWED_SYNC_TABLES` in `functions/lib/syncVersion.ts` automatically enables `?tables=products` and `?tables=anggota,products` in `versions.ts`.

---

## Q2. Backend Endpoints Mutating `products` / `product_categories` (and POS Checkout Exclusion)

### Endpoints That Mutate `products` or `product_categories`

| File | Handler / Action | Mutation | Lines | Notes for `bumpSyncVersion(..., 'products')` |
|---|---|---|---|---|
| `functions/api/products/index.ts` | `POST` (`action === 'bulk_set_stock'`) | `UPDATE products SET stock = ?` | `:243-272` | Bump when `updatedCount > 0` (alongside `safeRecalculateDashboardMetrics` at `:256-258`). |
| `functions/api/products/index.ts` | `POST` (`action === 'delete_all'`) | `DELETE FROM products` | `:274-314` | Bump when `deletedCount > 0` (or include `bumpSyncVersionStmt` in batch at `:294-299`). |
| `functions/api/products/index.ts` | `POST` (bulk Excel upsert, `Array.isArray(body.products)`) | Auto-creates `product_categories` (`:417-419`) + `INSERT INTO products ... ON CONFLICT(sku) DO UPDATE` (`:429-469`) | `:417-488` | Bump when `writtenCount > 0` (at `:475-477`). |
| `functions/api/products/index.ts` | `POST` (single product create) | `INSERT INTO products` | `:588-645` | Bump after insert (or include `bumpSyncVersionStmt` in batch at `:608-615`). Also see Q3 re: returning version or patching local cache. |
| `functions/api/products/[id].ts` | `PUT` / `PATCH` | `UPDATE products SET sku = ?, name = ?, ...` | `:188-247` | Bump after update (or in batch at `:220-227`). |
| `functions/api/products/[id].ts` | `DELETE` (`?soft=true` / `mode=deactivate`) | `UPDATE products SET is_active = 0` | `:278-304` | Bump after deactivate (or in batch at `:282-289`). |
| `functions/api/products/[id].ts` | `DELETE` (hard delete) | `DELETE FROM products WHERE id = ?` | `:327-363` | Bump after delete (or in batch at `:329-336`). |
| `functions/api/products/categories.ts` | `POST` (bulk import) | `UPDATE` / `INSERT INTO product_categories` | `:116-166` | Bump when `statements.length > 0` (`:149-151`) because `GET /api/products` joins `pc.name AS category_name` (`functions/api/products/index.ts:135,145,174,184`). |
| `functions/api/products/categories.ts` | `POST` (single create) | `INSERT INTO product_categories` | `:190-218` | Bump after insert. |
| `functions/api/products/categories.ts` | `PUT` | `UPDATE product_categories SET name = ?` | `:274-302` | Bump after update (renaming category changes `category_name` on joined products). |
| `functions/api/products/categories.ts` | `DELETE` | `DELETE FROM product_categories` | `:336-350` | Bump after delete. |
| `functions/api/products/stock-movements.ts` | `POST` Case 1 (batch restock/purchase, `Array.isArray(body.items)`) | `UPDATE products SET stock = stock + ?, buy_price = ...` | `:486-624` | Bump after `executeChunkedBatch` (`:594-595`). |
| `functions/api/products/stock-movements.ts` | `POST` Case 2 (single stock movement) | `UPDATE products SET stock = ...` | `:699-755` | Bump after `env.DB.batch(case2Statements)` succeeds (`:743-746`). |
| `functions/api/purchase-returns/index.ts` | `POST` | `UPDATE products SET stock = stock - ?` | `:525-534`, `:659` | Bump after batch succeeds (`:659`). |
| `functions/api/purchase-returns/[id]/complete.ts` | `POST` | `UPDATE products SET stock = stock + ?` | `:111-118`, `:153-160` | Bump after `env.DB.batch(statements)` succeeds (`:153-159`). |
| `functions/api/stock-opname/tasks.ts` | `POST` (resolve opname task) | `UPDATE products SET stock = ?` | `:529-536`, `:609-613` | Bump when `appliedDelta !== 0` (`:611-613`). |
| `functions/api/reports/retail/import-sales.ts` | `POST` | Auto-creates missing SKUs via `INSERT INTO products ... ON CONFLICT(sku) DO NOTHING` | `:202-249`, `:441-453` | Bump when `createdProducts > 0` (`:441-452`). |
| `functions/api/pos/settings.ts` | `POST`/`PUT`/`PATCH` (`action === 'cleanup_parked'`) | `UPDATE products SET stock = stock + ?` | `:383-408` | Bump when `cleanedCount > 0` (`:403-405`). |
| `functions/api/pos/parked-notes.ts` | `GET` (auto-expire), `POST` (reserveStock), `DELETE` (restore stock) | `UPDATE products SET stock = ...` | `:141-147`, `:372-383`, `:534-541` | **Design decision for planner**: routine park/resume is POS-cashier flow (POS already patches locally on hold and refreshes on resume/close). Decide whether `parked-notes.ts` should skip bumping (like checkout) or bump on expire/delete. |

### Explicitly Excluded / Non-Mutating Endpoints
- **POS Checkout (DO NOT bump `'products'`)**: Exact path is **`functions/api/pos/checkout.ts`** (`onRequestPost` at `:106`, atomic stock deduction `UPDATE products SET stock = CASE WHEN stock >= ? THEN stock - ? ELSE NULL END` at `:490-499`). Must **not** call `bumpSyncVersion(..., 'products')` so routine POS checkouts incur 0 extra D1 row writes and do not trigger full catalog re-downloads on other cashiers.
- **System Reset**: `functions/api/system/reset.ts` lists `'product_categories'` and `'products'` in `PRESERVED_MASTER_TABLES` (`:22-32`). Neither `reset_transactional` nor `reset_all_members` deletes or mutates `products` or `product_categories` (`:34-88`, `:190-330`).

---

## Q3. `POST /api/products` Response & `QuickAddProductModal` Flow

### Backend `POST /api/products` Single-Create Response
- File: `functions/api/products/index.ts:587-645`.
- Constructs `product` via `serializeProduct({ id, sku, name, category_id, category_name, unit, buy_price, sell_price, stock, min_stock_alert, is_active, created_at, updated_at })` (`:617-631`), writes `audit_logs` (`:633-642`), and returns:
  ```ts
  return jsonResponse({ product }, 201); // functions/api/products/index.ts:644
  ```
- Does not currently return a `syncVersion` field.

### Frontend `QuickAddProductModal`
- Exact path: **`src/components/pos/QuickAddProductModal.tsx`** (`:1-316`).
- Props (`:5-10`): `{ isOpen, initialQuery, onClose, onCreated: (newProduct: Produk, qtyToCart: number) => void }`.
- Submission (`:94-120`):
  - Calls `apiFetch<{ product?: Produk }>('/api/products', { method: 'POST', body: JSON.stringify({ sku, name, sell_price, buy_price, stock, unit, min_stock_alert: 0, is_active: true }) })` (`:96-108`).
  - Validates `if (!res?.product) throw new Error(...)` (`:110-112`).
  - Invokes `onCreated(res.product, parsedQty)` (`:114`).
- Consumer in `src/pages/pos/index.tsx:972-1010`:
  - `onCreated` prepends/replaces `createdProduct` into React `products` state, calls `savePosCatalogCache(next)` (`:980-987`), and inserts/increments the item in `cart` (`:989-1010`).

---

## Q4. `siskop_pos_catalog_cache_v1` References & Current Load/Cache/Patch/Invalidate Flow

### All References to `siskop_pos_catalog_cache_v1` in `src/`
1. `src/pages/pos/index.tsx:62` — `const POS_CATALOG_CACHE_KEY = 'siskop_pos_catalog_cache_v1';` (used in `loadPosCatalogCache` at `:64-79` and `savePosCatalogCache` at `:81-90`).
2. `src/pages/admin/ManajemenProduk.tsx:339` — `localStorage.removeItem('siskop_pos_catalog_cache_v1');` inside `handleImportConfirm` after `batchUpsertProducts`.
3. `src/pages/admin/ManajemenKategori.tsx:146` — `localStorage.removeItem('siskop_pos_catalog_cache_v1');` inside `handleImportConfirm` after `batchInsertCategories`.
4. `src/services/retail-report.service.ts:464` — `localStorage.removeItem('siskop_pos_catalog_cache_v1');` after `importHistoricalSalesBatch` when `createdProducts > 0`.
5. `src/utils/retailImporter.test.ts:476` — `expect(removeItemMock).toHaveBeenCalledWith('siskop_pos_catalog_cache_v1');`.

### How Each File Currently Handles POS Products
- **`src/pages/pos/index.tsx`**:
  - Mount (`:329-336`): hydrates `products` from `loadPosCatalogCache()` (localStorage), then unconditionally calls `loadProductCatalog()` AND `loadActivePosMembers()`.
  - `loadProductCatalog` (`:158-179`): calls `apiFetch('/api/products?active_only=true&in_stock=true')`, filters `p.is_active && p.stock > 0`, sets React state, saves to `localStorage`.
  - Refresh call sites: mount (`:333`), `handleReloadParked` (`:646`), `ProductSearchInput` `onRefreshCatalog` button (`:725`), `ParkedTransactionsModal.onClose` (`:903`).
  - Local cache patching:
    - `syncLocalCatalogStock` (`:181-200`): deducts `qty` from matching `products` in state, filters `is_active && stock > 0`, calls `savePosCatalogCache(next)`. Invoked on `handleHoldTransaction` (`:425`) and `handleCheckoutSuccess` (`:570`).
    - `EditItemPriceModal` `onSuccess` (`:960-968`): updates `sell_price` in state and calls `savePosCatalogCache(next)`.
    - `QuickAddProductModal` `onCreated` (`:980-987`): prepends/replaces `createdProduct` in state and calls `savePosCatalogCache(next)`.
- **`src/components/pos/ProductSearchInput.tsx`**:
  - Purely receives `products`, `onRefreshCatalog`, `isRefreshingCatalog`, `onQuickAdd` via props (`:4-33`). Filters `products` in memory (`:39-41`). Renders "Refresh Katalog" button (`:149-164`). Does not touch `localStorage` or `masterSyncCache`.
- **`src/services/productService.ts`**:
  - `fetchProductsPage` (`:76-116`): server-side paginated `GET /api/products?page=...&limit=...` (used by `ManajemenProduk`).
  - `fetchAllProductsPaged` (`:121-126`): full catalog `GET /api/products` (currently uncached).
  - `importProductsFromExcel` (`:134-246`): chunked `POST /api/products` (`{ products: batch }`).
  - `resetAllProductStockToZero` (`:251-253`), `deleteAllProductsInventory` (`:258-265`), `bulkSetAllProductStock` (`:270-278`), `updateProductSellPriceFromPos` (`:284-298`).
  - Currently has **zero** `masterSyncCache` calls or invalidations.
  - Note: `src/services/productExcelService.ts:426-432` delegates `batchUpsertProducts` to `importProductsFromExcel`.
  - Note: `src/services/koperasiService.ts:365-400` exports `getProduk`, `addProduk`, `updateProduk`, `deleteProduk` — currently has **zero** `invalidateMasterCache('products')` calls.
- **`src/pages/admin/ManajemenProduk.tsx`**:
  - Loads paginated table via `fetchProductsPage` (`:111-136`) — stays server-paginated.
  - Mutates via `updateProduk` (`:248`), `addProduk` (`:251`), `batchUpsertProducts` (`:335`, followed by `localStorage.removeItem('siskop_pos_catalog_cache_v1')` at `:339`), `deleteProduk` (`:367`), `bulkSetAllProductStock` (`:422`), `resetAllProductStockToZero` (`:442`), `deleteAllProductsInventory` (`:445`).

---

## Q5. `src/utils/masterSyncCache.ts` & Combining `anggota,products` on `/admin/kasir`

### Current Implementation (`src/utils/masterSyncCache.ts`)
- Constants (`:3-6`): `MASTER_SYNC_DB_NAME = 'siskop_master_cache_v1'`, `MASTER_SYNC_DB_VERSION = 1`, `MASTER_SYNC_STORE_NAME = 'master_tables'`, `VERSION_CHECK_COOLDOWN_MS = 15_000`.
- `SyncMasterTable` (`:8`): `'anggota' | 'deposit_types' | 'loan_types'` → extend to include `'products'`.
- `getServerSyncVersions(tables)` (`:249-375`):
  - Deduplicates & sorts table names (`normalizeRequestedTables` at `:56-58`, so `['anggota', 'products']` → `'anggota,products'`).
  - Deduplicates concurrent in-flight exact or superset requests (`:258-267`).
  - Uses native `globalThis.fetch('/api/sync/versions?tables=...', { credentials: 'include', cache: 'no-store' })` (never `apiFetch`), handles `401 SESSION_REPLACED`, fails open to `null` on errors.
- `loadSyncedMasterData<T>(options)` (`:443-505`):
  1. Checks `options.prefetchedVersions?.versions?.[options.tableName]` (`:446-447`).
  2. If `!options.forceRefresh && !hasPrefetchedVersion`, checks `getCachedMasterWithinCooldown` (15s cooldown via `lastVersionCheckedAt`, `:449-454`).
  3. Otherwise resolves `serverVersion` from `prefetchedVersions` or calls `getServerSyncVersions([options.tableName])` (`:456-464`).
  4. If server version unavailable, fails open to `options.fetcher()` (`:466-474`).
  5. If `!options.forceRefresh` and `cached.version === serverVersion`, marks checked and returns `{ data, version, source: 'cache', syncedAt }` (`:476-487`).
  6. Otherwise runs `options.fetcher()`, persists to IndexedDB + memory fallback (`writeCacheEntry`), marks checked, returns `source: 'network'` (`:489-504`).
- `invalidateMasterCache(tableName)` (`:510-520`): deletes `tableName` from `memoryFallbackCache`, `failedIdbTables`, `lastVersionCheckedAt`, and IndexedDB store.
- `clearAllMasterSyncCache()` (`:525-539`): clears all stores/maps; automatically purges `'products'` on logout/session expiry with no extra wiring needed.
- **Gap to note for planner**: `masterSyncCache.ts` currently has no helper to mutate/patch cached `data` in place (e.g., `patchMasterCacheData<T>(tableName, updater)`) while preserving `version` and `syncedAt`. Adding one lets POS `syncLocalCatalogStock`, inline price edit, and `QuickAddProductModal` update the IndexedDB `'products'` entry in place without dropping the cached `version`.

### Combining `anggota` and `products` into 1 Call on `/admin/kasir` Mount
- Follow the exact Phase 112 pattern used in `src/pages/admin/ManajemenAnggota.tsx:455-473` and `src/pages/admin/ManajemenProdukSimpanPinjam.tsx:57-76`:
  1. On mount in `POSPage`, call `const prefetchedVersions = await getServerSyncVersions(['anggota', 'products']);` (1 single `GET /api/sync/versions?tables=anggota,products` request).
  2. Pass `prefetchedVersions` into both:
     - `fetchSyncedActivePosMembers({ prefetchedVersions })` → `getSyncedActiveMembers({ forceRefresh, prefetchedVersions })` (`MasterFetchOptions` in `src/services/memberService.ts:199,211,283` already supports `prefetchedVersions`!).
     - `loadProductCatalog({ prefetchedVersions })` → synced product loader calling `loadSyncedMasterData({ tableName: 'products', prefetchedVersions, ... })`.
  3. Notice `loadProductCatalog` previously fetched `/api/products?active_only=true&in_stock=true` (`src/pages/pos/index.tsx:161-165`), whereas `fetchAllProductsPaged` fetches `/api/products` (`src/services/productService.ts:121-126`). Caching the full `products` list under `'products'` and filtering `p.is_active && p.stock > 0` in memory (mirroring `getSyncedMembers` + `getSyncedActiveMembers` in `src/services/memberService.ts:275-286`) allows a single unified `'products'` cache entry shared across POS and other consumers with 0 duplicate cache keys.

---

## Q6. Existing Test Coverage & Tests Impacted by Phase 113

| Test File | What It Covers | Phase 113 Impact |
|---|---|---|
| `functions/lib/syncVersion.test.ts` (148 lines) | `ALLOWED_SYNC_TABLES`, `isAllowedSyncTable`, `parseSyncTablesParam`, `bumpSyncVersionStmt`, `bumpSyncVersion` | **Must update**: `:56,70,74,78` explicitly assert 3 tables `['anggota', 'deposit_types', 'loan_types']`. |
| `functions/api/sync/versions.test.ts` (205 lines) | `GET /api/sync/versions` auth, 400, default all tables, subset filtering, read-only SQL | **Must update**: `:114-146` explicitly asserts default returns 3 tables `['anggota', 'deposit_types', 'loan_types']`. |
| `functions/api/sync/mutationHooks.test.ts` (497 lines) | Verifies `bumpSyncVersion` calls on `deposit_types`, `loan_types`, `anggota` endpoints | Good reference/pattern for adding `products` + `product_categories` mutation hook tests (and verifying `pos/checkout.ts` does NOT bump). |
| `src/utils/masterSyncCache.test.ts` (711 lines) | IndexedDB + memory fallback, 15s cooldown, `prefetchedVersions`, in-flight dedup, `invalidateMasterCache`, `clearAllMasterSyncCache`, 401 `SESSION_REPLACED` | Extend with `'products'` and any new in-place patch helper tests. |
| `src/services/productSyncCache.test.ts` (621 lines) | **Note**: Tests `deposit_types`, `loan_types`, and `satker` ("Produk Simpan Pinjam"), **not** retail `products`. | No breaking changes expected; keep separate or add dedicated retail product sync cache test file. |
| `src/services/productExcelService.test.ts` | Excel template/parse/import (`batchUpsertProducts` → `importProductsFromExcel`) | Check mock compatibility if `importProductsFromExcel` calls `invalidateMasterCache('products')`. |
| `src/utils/retailImporter.test.ts` (527 lines) | Historical retail sales importer | **Check/update**: `:476` asserts `expect(removeItemMock).toHaveBeenCalledWith('siskop_pos_catalog_cache_v1')`. |
| `src/pages/pos/index.test.tsx` (166 lines) | `fetchSyncedActivePosMembers`, `POSPage` static render, `getMemberFinancials` live call | Extend for combined `anggota,products` prefetch, synced catalog load, and local stock patching. |
| *(Missing)* | No dedicated test files exist for `functions/api/products/*`, `src/services/productService.ts`, or `src/pages/admin/ManajemenProduk.tsx`. | New unit tests should be added in Phase 113. |

---

## Unknowns / Open Design Points
- **Parked notes (`functions/api/pos/parked-notes.ts`)**: It mutates `products.stock` on `GET` (auto-expire), `POST` (reserve stock), and `DELETE` (cancel/resume). Planner should explicitly decide whether `parked-notes.ts` should bump `'products'` or stay excluded like `pos/checkout.ts` (since `POSPage` already patches stock locally on hold and calls `loadProductCatalog` on resume/close).
- **Backward-compatible `localStorage` cleanup**: `retail-report.service.ts:464` (tested by `retailImporter.test.ts:476`), `ManajemenProduk.tsx:339`, and `ManajemenKategori.tsx:146` currently remove `siskop_pos_catalog_cache_v1`. Planner should decide whether to remove the legacy key on POS migration/logout only, or remove all references and update `retailImporter.test.ts:476`.
