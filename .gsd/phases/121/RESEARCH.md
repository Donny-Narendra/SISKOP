# Phase 121 Research — Manajemen Pembelian (`/admin/pembelian`)

**Mode:** research (Level 2)  
**Scope:** Schema & migrations, backend API endpoints, `audit_logs` compliance, Phase 120 delta-sync & `masterSyncCache.ts` patterns, Option B `DataOriginScope` / `DataOriginValue`, and `ManajemenPembelian.tsx` UI + existing Vitest coverage.

---

## 1. Database Schema, Columns, Indexes & Latest Migration

**Latest migration:** `migrations/0019_idx_products_updated_at.sql` (adds `idx_products_updated_at ON products (updated_at)` for Phase 120 delta sync). Next available migration number is **`0020_*`**.

### Tables Backing Manajemen Pembelian

| Table | Source | Key Columns | Existing Indexes | Gaps / Notes |
|---|---|---|---|---|
| `purchases` | `migrations/0003_pos_cashflow_closing.sql:50-62` | `id`, `invoice_number`, `supplier_id`, `supplier_name`, `purchase_date`, `total_amount`, `payment_status` (`'paid' \| 'unpaid' \| 'partial'`, default `'paid'`), `notes`, `created_by`, `created_at`, `updated_at` | `idx_purchases_invoice_number (invoice_number)` (L64), `idx_purchases_purchase_date (purchase_date DESC)` (L65), `idx_purchases_supplier_id (supplier_id)` (L66) | **No index on `purchases(updated_at)` yet** — needed if `?updated_after=` delta sync is added to `purchases` (next migration `0020_*`). |
| `purchase_items` | `migrations/0003_pos_cashflow_closing.sql:68-76` | `id`, `purchase_id` (FK CASCADE), `product_id` (FK RESTRICT), `qty`, `buy_price`, `subtotal`, `created_at` | `idx_purchase_items_purchase_id (purchase_id)` (L78), `idx_purchase_items_product_id (product_id)` (L79) | No `updated_at` column; child rows are keyed by `purchase_id`. |
| `stock_movements` | `migrations/0003_pos_cashflow_closing.sql:118-134` | `id`, `product_id`, `movement_type` (`'purchase' \| 'sale' \| 'return' \| 'adjustment' \| 'opname' \| 'restock'`), `qty_in`, `qty_out`, `unit_cost`, `reference_id`, `reference_no`, `supplier_invoice_number`, `transaction_date`, `notes`, `created_by`, `created_at` | `idx_stock_movements_product_date (product_id, transaction_date)` (`0003`:L136), `idx_stock_movements_invoice (supplier_invoice_number)` (`0003`:L137), `idx_stock_movements_created_at` (`0009`:L5), `idx_stock_movements_transaction_date` (`0013`:L30-31) | `reference_id` links to `purchases.id` on purchase/restock. |
| `suppliers` | `migrations/0003_pos_cashflow_closing.sql:40-46` | `id`, `name`, `phone`, `address`, `created_at` | `idx_suppliers_name (name)` (L48) | API exists (`functions/api/suppliers.ts`), not currently called by `ManajemenPembelian.tsx`. |
| `products` | `migrations/0003_pos_cashflow_closing.sql:21-34` | `id`, `sku`, `name`, `category_id`, `unit`, `buy_price`, `sell_price`, `stock`, `min_stock_alert`, `is_active`, `created_at`, `updated_at` | `idx_products_category_id` (L36), `idx_products_name` (L37), `idx_products_updated_at` (`0019`:L3). (`idx_products_active` dropped in `0009`:L7.) | Ready for delta sync via `updated_at`. |
| `sync_versions` | `migrations/0014_create_sync_versions.sql:7-17` | `table_name TEXT PRIMARY KEY`, `version INTEGER`, `updated_at TEXT` | PK only (no secondary indexes) | Seeded with `anggota`, `deposit_types`, `loan_types` (`0014`), `products` (`0015`), `savings_rate_tiers` (`0016`). **`purchases` is not yet seeded or whitelisted.** |

---

## 2. Backend API Endpoints Called by `ManajemenPembelian.tsx` & Services

There is **no** `functions/api/purchases*` directory. All purchase operations route through `functions/api/products/stock-movements.ts` (plus direct `/api/products` and `/api/audit-logs` calls):

| Flow | Frontend Caller | Backend Endpoint & Handler | Current Behavior & Efficiency Issues |
|---|---|---|---|
| **(a) List purchase history** | `ManajemenPembelian.tsx:172` → `getFakturPembelian()` (`src/services/purchaseInvoiceService.ts:71-99`) | `GET /api/products/stock-movements?mode=purchases` (`functions/api/products/stock-movements.ts:136-199`) | **Full table scan on every mount & save:** no IndexedDB cache, no `updated_after`, no pagination. Also queries **all** `purchase_items` unconditionally (`stock-movements.ts:170-178`) even when `start_date`/`end_date`/`supplier_invoice_number` filters are applied. **Redundant calls:** `generateNextPurchaseInvoiceNumber()` (`purchaseInvoiceService.ts:209`) and `isPurchaseInvoiceNumberExists()` (`purchaseInvoiceService.ts:231`) each re-call `getFakturPembelian()` (two extra full D1 reads per invoice creation!). |
| **(a2) Load products catalog** | `ManajemenPembelian.tsx:173` → `getProduk()` (`src/services/koperasiService.ts:399-411`) | `GET /api/products` (`functions/api/products/index.ts:248-285`) | **Bypasses IndexedDB:** `getProduk()` calls `GET /api/products` directly instead of `loadSyncedProductsCatalog()` (`src/services/productService.ts:248-290`), causing a full `products` D1 read on every page visit and after every save. |
| **(b) Purchase detail & items** | `ManajemenPembelian.tsx:299-312` (`handleOpenDetailModal`) | Items already embedded in `mode=purchases` list; additionally calls `getPurchaseAuditLogs(faktur.id)` → `GET /api/audit-logs?table_name=purchases&limit=1000` (`src/services/purchaseService.ts:346-349`) | Reads up to 1,000 rows from `audit_logs` on every detail modal open even though `audit_logs` writes are bypassed globally. |
| **(c) Create purchase / restock** | `ManajemenPembelian.tsx:282-286` → `catatRestockFaktur()` (`src/services/purchaseInvoiceService.ts:102-161`) | `POST /api/products/stock-movements` (`functions/api/products/stock-movements.ts:357-670`) with `movement_type: 'purchase', create_purchase: true` | Atomically batches `INSERT INTO purchases`, `UPDATE products` (`stock = stock + ?`, `buy_price`, `updated_at = nowIso`), `INSERT INTO purchase_items`, `INSERT INTO stock_movements`, optional `INSERT INTO cash_flow` (when `payment_status === 'paid'`), and `buildMarkFiscalMonthDirtyStmt`. Returns `{ success, purchase_id, invoice_number, total_cost, cash_flow_id, movements, products: updatedProducts, sync_version }`. Frontend patches IndexedDB via `patchCachedProductRows<Produk>(normalizedProducts)` (`purchaseInvoiceService.ts:149`), then `ManajemenPembelian.tsx:289` still calls full `fetchData()`! |
| **(d) Edit purchase / invoice** | `ManajemenPembelian.tsx:506-518` → `updatePurchaseInvoice()` (`src/services/purchaseService.ts:291-329`) | **None (missing in D1 backend!)** `functions/api/products/stock-movements.ts` only exports `onRequestGet` and `onRequestPost`. | `updatePurchaseInvoice()` never calls `apiFetch`; it only executes `fallbackUpdatePurchaseInvoice()` (`purchaseService.ts:158-289`) against an in-memory mock array and throws `"Faktur pembelian dengan ID ... belum mendukung penyuntingan atomik di backend D1 saat ini."` (`purchaseService.ts:169-171`) for any real D1 purchase. |
| **(e) Supplier debt settlement / delete** | None | None | Neither `ManajemenPembelian.tsx` nor `stock-movements.ts` implements supplier selection, `payment_status` UI, supplier debt settlement, or purchase deletion. (`functions/api/suppliers.ts` only provides `GET`/`POST /api/suppliers`.) |

---

## 3. `audit_logs` Writes Compliance

- `functions/api/products/stock-movements.ts` still contains `await writeAuditLog(env.DB, ...)` calls at **L640-655** (Case 1: purchase/restock) and **L834-844** (Case 2: opname/adjustment/return).
- However, `writeAuditLog` in `functions/lib/audit.ts:59-64` is **already bypassed at the code level** (returns `{ written: false }` immediately with **0 SELECT and 0 INSERT queries** to D1).
- Grep across `functions/**/*.ts` confirmed **0 direct `INSERT INTO audit_logs` statements** anywhere in the backend.
- Existing test `functions/api/sync/productsMutationHooks.test.ts:808, 860` explicitly asserts **0 `audit_logs` writes** on `POST /api/products/stock-movements` (Case 1 & Case 2).
- **Remaining read waste:** `getPurchaseAuditLogs()` (`src/services/purchaseService.ts:340-385`) still queries `GET /api/audit-logs?table_name=purchases&limit=1000` whenever the Detail Modal is opened (`ManajemenPembelian.tsx:304`). Removing or guarding that call avoids unnecessary D1 reads on an inactive table.

---

## 4. Phase 120 Delta Sync Pattern (`functions/api/products` & `stock-movements.ts`)

### How `GET /api/products` Handles Delta Sync (`functions/api/products/index.ts`)
- **Validation (L137-149):** When `!hasPagination && updatedAfter`, rejects invalid or numeric-only `updated_after` with `400`, otherwise prepends `p.updated_at > ?` to `WHERE`.
- **Delta response (L208-246):** Queries `ORDER BY p.updated_at ASC, p.id ASC` alongside `readProductsSyncVersion(env.DB)`. Computes `serverMaxUpdatedAt = computeMaxProductUpdatedAt(items) ?? updatedAfter` (L62-73, L236). Returns `{ items, delta: true, sync_version, server_max_updated_at }`.
- **Full response (L248-285):** Returns `{ products, total, sync_version, server_max_updated_at }`.

### Structural vs. Routine `sync_versions` Rule (Phase 120)
- Confirmed in `functions/api/sync/productsMutationHooks.test.ts:461-1180`:
  - **Routine mutations** (single product create/edit/adjust, POS checkout, `POST /api/products/stock-movements` Case 1 restock & Case 2 adjustment/opname) emit **0 `sync_versions` bumps**. Instead, they stamp `products.updated_at = nowIso` (`new Date().toISOString()`), return the mutated serialized `products` + current `sync_version`, and let other tabs/clients pick up changes via `?updated_after=`.
  - **Structural mutations** (bulk Excel import, category CRUD, hard-delete, `bulk_set_stock`, `delete_all`) call `bumpSyncVersion(env.DB, 'products')` once so clients trigger a full re-sync.
- **Current `POST /api/products/stock-movements` compliance (`stock-movements.ts`):**
  - Uses uniform ISO `nowIso = new Date().toISOString()` (L350) for `purchases.created_at`, `purchases.updated_at` (L480-481), `products.updated_at` (L496), `purchase_items.created_at` (L514), `stock_movements.created_at` (L543), and `cash_flow.created_at` (L589).
  - Emits **0 `sync_versions` bumps** and returns `products: updatedProducts` (serialized via `serializeProduct`, L602-633, L665) + `sync_version` (L637, L666).
  - **Gap for purchase edits:** Since no backend `PUT` endpoint exists for editing purchases yet, any new edit endpoint must follow the exact same contract (uniform ISO `nowIso` on `purchases.updated_at` & `products.updated_at`, atomic stock-delta reconciliation with non-negative stock guard, 0 `audit_logs` writes, 0 `sync_versions` bumps for routine stock/price updates, and returning `products` + `purchase` + `sync_version`).

---

## 5. `src/utils/masterSyncCache.ts` & `loadSyncedProductsCatalog()`

### `masterSyncCache.ts` Architecture
- **IndexedDB store (`L4-7`):** DB `siskop_master_cache_v1` (v1), object store `master_tables` (`keyPath: 'tableName'`), `VERSION_CHECK_COOLDOWN_MS = 15_000`.
- **Whitelisted tables (`masterSyncCache.ts:11-19` & `functions/lib/syncVersion.ts:6-25`):**  
  `'anggota' | 'deposit_types' | 'loan_types' | 'products' | 'savings_rate_tiers' | 'active_loans' | 'member_deposits' | 'flexible_credits'`.  
  *(If `purchases` is added to `masterSyncCache`, both `SyncMasterTable` unions, `MASTER_SYNC_TABLE_CONFIGS`, `ALLOWED_SYNC_TABLES`, and a `0020_*` migration seeding `sync_versions` for `'purchases'` + indexing `purchases(updated_at)` are required.)*
- **`loadOrDeltaSyncMasterData()` (`L721-901`):**
  1. Within 15s cooldown (and no `forceFullRefresh`/`forceDeltaCheck`), returns cached array tagged `INDEXEDDB_CACHE` (`syncMode: 'cache'`, 0 network calls).
  2. Otherwise checks `/api/sync/versions` (via raw `fetch`, deduplicated in-flight).
  3. If cache is missing, has no `lastSyncedAt`, `forceFullRefresh` is true, or `serverVersion !== cached.version`: runs `fullFetcher()`, stores `lastSyncedAt = serverMaxUpdatedAt || max(updated_at) || syncedAt`, tags all rows `D1_LIVE` via `markDataOrigin(items, 'D1_LIVE', { deep: true })`.
  4. If versions match: calls `deltaFetcher(cached.lastSyncedAt)`. If `deltaItems.length === 0`, returns cached rows tagged `INDEXEDDB_CACHE`. Otherwise merges by `id`, tagging untouched cached rows `INDEXEDDB_CACHE` and delta rows `D1_LIVE` via WeakMap (`src/utils/dataOrigin.ts:14, 33-92`), and advances `lastSyncedAt` to `server_max_updated_at`.
- **`patchCachedProductRows()` (`L954-1015`):** Patches/inserts specific product rows in IndexedDB in-place **without advancing `lastSyncedAt`**, tagging untouched rows `INDEXEDDB_CACHE` and patched rows `D1_LIVE`.

### `loadSyncedProductsCatalog()` (`src/services/productService.ts:248-290`)
- Wraps `loadOrDeltaSyncMasterData<Produk>({ tableName: 'products', fullFetcher: fetchFullProductsCatalogMeta, deltaFetcher: fetchProductsDelta, ... })`.
- Maps rows through `normalizeProductRow()` (`productService.ts:72-86`), which calls `peekDataOrigin(p)` before cloning and re-applies `markDataOrigin(normalized, origin, { deep: true })` so per-row WeakMap tags survive normalization.
- Supports `activeOnly`, `inStockOnly`, `forceFullRefresh`, `forceDeltaCheck`, `onSyncMeta`.

---

## 6. Option B 3-Layer DataOrigin Pattern (`ManajemenProduk.tsx` Reference)

In `src/components/common/DataOriginScope.tsx`:
- `DataOriginScope` (L23-47) sets `data-origin={origin ?? getDataOrigin(source, fallback)}` on its element (`div | span | tbody | tr | td | section`).
- `DataOriginValue` (L57-82) sets `data-origin-value="true"` and optional `data-origin` on computed values (`span | div | p | strong | dd`).
- Colors (`src/utils/dataOrigin.ts:151-163`): `D1_LIVE` = emerald (`#047857`), `INDEXEDDB_CACHE` = black (`#000000`), `VIRTUAL_COMPUTED` = violet (`#6d28d9`).

**Option B implementation in `src/pages/admin/ManajemenProduk.tsx`:**
1. **Layer 1 (Static chrome / labels / `<thead>`):** Outer wrapper `<DataOriginScope origin="INDEXEDDB_CACHE">` (`L941`–`L2347`) keeps static labels and table headers black.
2. **Layer 2 (Per-row origin):** Each `<tr>` is wrapped in `<DataOriginScope as="tr" key={p.id} source={p} fallback="INDEXEDDB_CACHE" ...>` (`L1309-1390`), dynamically rendering cached rows black and freshly synced/mutated rows emerald green.
3. **Layer 3 (Computed KPIs / totals):** KPI summary cards wrap computed numbers in `<DataOriginValue origin="VIRTUAL_COMPUTED" as="p" ...>` (`L1060-1100`).

**Current state in `src/pages/admin/ManajemenPembelian.tsx`:**
- Wraps both the create-form view (`L594`) and list view (`L822`) in a coarse `<DataOriginScope origin="D1_LIVE">`.
- Does **not** import `DataOriginValue`, has **no** per-row `<DataOriginScope as="tr" source={faktur}>`, and has **no** `VIRTUAL_COMPUTED` wrapping on totals/KPIs.

---

## 7. `ManajemenPembelian.tsx` Structure & Existing Vitest Coverage

### Components, Modals & State in `src/pages/admin/ManajemenPembelian.tsx` (1,358 lines)
- **State (`L89-133`):** `fakturList`, `products`, `koperasiProfile`, `loading`, `currentUser`, `isFormOpen`, `noFaktur`, `tanggal`, `isManualNoFaktur`, `isGeneratingNoFaktur`, `isSubmittingFaktur`, `items` (cart), `isItemModalOpen`, `selectedProductId`, `qty`, `hargaBeli`, `selectedFaktur`, `checklistData`, `auditLogs`, `isLoadingAudit`, `isEditModalOpen`, `editingFaktur`, `editNoFaktur`, `editTanggal`, `editItems`, `changeReason`, `isSavingEdit`, `currentPage`, `itemsPerPage` (10/25/50/100).
- **List View (`L820-961`):**
  - Header with Export Excel (`exportToExcel`), Export PDF (`exportToPDF`), and "Input Faktur" button.
  - **No KPI summary cards, no search/date filter bar, no supplier column, no payment/debt status.**
  - 5-column table: Tanggal, No. Faktur, Jml Item (`faktur.items.length` Macam), Total Nilai, Aksi (Detail `Eye` button, Edit `Edit3` button — admin-only).
  - Client-side pagination footer (`L919-959`).
- **Create Invoice View (`isFormOpen`, `L591-818`):**
  - Full-page form with auto/manual `noFaktur` (and `Auto` refresh button), `tanggal`, cart items table with `cartTotal` (`L297`), remove-item button, and "Simpan Faktur Pembelian" button.
  - **Add Item Modal (`isItemModalOpen`, `L747-814`):** Uses `<ProductSearchAutocomplete>` (`L759`), `qty` (auto-focused on select), and `hargaBeli`.
- **Detail & Verification Modal (`selectedFaktur`, `L964-1188`):**
  - Displays invoice items, interactive physical-receipt checklist (`GENERAL_CHECKLIST_ITEMS`, `itemChecks`, `generalChecks`, `inspectorNotes`, "Cocok Semua"), PDF Download & Print via `generatePurchaseInvoicePdf`, and Audit Log history section (`auditLogs`).
- **Edit Invoice Modal (`isEditModalOpen && editingFaktur`, `L1191-1354`):**
  - Edits `editNoFaktur`, `editTanggal`, `editItems` (qty & hargaBeli), `changeReason` (min 10 chars), and displays `editCartTotal` (`L531`). Currently fails on real D1 invoices because `updatePurchaseInvoice` has no backend endpoint.

### Existing Vitest Test Coverage
- `src/services/purchaseInvoiceService.test.ts` — 12 tests (`getFakturPembelian`, `catatRestockFaktur`, `getRiwayatStok`, `generateNextPurchaseInvoiceNumber`, `isPurchaseInvoiceNumberExists`).
- `src/services/purchaseService.test.ts` — 22 tests (`updatePurchaseInvoice` validation & mock fallback, `getPurchaseAuditLogs`, `isValidUUID`, `recordPurchaseAuditLog`).
- `src/utils/purchaseInvoicePdf.test.ts` — PDF generator tests.
- `src/utils/masterSyncCache.test.ts` — `masterSyncCache` core & delta sync tests.
- `src/services/productSyncCache.test.ts` & `src/services/productService.test.ts` — product catalog sync tests.
- `src/components/common/ProductSearchAutocomplete.test.tsx` — autocomplete tests.
- `functions/api/sync/productsMutationHooks.test.ts` — backend tests including `POST /api/products/stock-movements` Case 1 & Case 2 (`L807-904`).
- **Gaps:** No `src/pages/admin/ManajemenPembelian.test.tsx` and no dedicated `functions/api/products/stock-movements.test.ts` (for `GET ?mode=purchases`, `?updated_after=`, or `PUT` edit).

---

## Unknowns / Open Design Decisions for Planning
- Whether Phase 121 will implement backend `PUT /api/products/stock-movements` (or `PUT /api/purchases/[id]`) to make Edit Faktur work atomically on D1, or keep scope focused strictly on D1 read/write optimization + IndexedDB delta sync + Option B DataOrigin.
- Whether `purchases` should be added to `sync_versions` + `masterSyncCache.ts` (requiring migration `0020_*` for `idx_purchases_updated_at` and `sync_versions` seed) or use a lighter date-range/delta strategy without `sync_versions`.
