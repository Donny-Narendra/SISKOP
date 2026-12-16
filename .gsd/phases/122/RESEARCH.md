---
phase: 122
title: "Period-Scoped IndexedDB Cache + Delta Sync (created_after) & Lazy Receipt Cache pada Halaman Laporan Retail (/admin/laporan-retail)"
researched_at: 2026-12-16
level: 2
status: complete
---

# Phase 122 Research: Laporan Retail (`/admin/laporan-retail`)

## 1. Frontend Retail Report & Receipt Modal

### 1.1 File Inventory
- Page: `src/pages/admin/laporan-retail/index.tsx` (2001 lines — sole file in `src/pages/admin/laporan-retail/`).
- Report service: `src/services/retail-report.service.ts` (537 lines).
- Receipt modal: `src/components/admin/SaleReceiptModal.tsx` (853 lines).
- POS checkout service & page: `src/services/posCheckoutService.ts` (538 lines), `src/pages/pos/index.tsx`.
- Shift service: `src/services/cashierShiftService.ts` (500+ lines).
- Product catalog service: `src/services/productService.ts` (670 lines).
- Import/Export utilities: `src/utils/retailImporter.ts`, `src/utils/retailExporter.ts` (595 lines).

### 1.2 Current UI Structure on `/admin/laporan-retail` (`src/pages/admin/laporan-retail/index.tsx`)
- **Date Range Toolbar** (`index.tsx:681-742`): `startDate`, `endDate` (default `today`), presets (`Hari Ini`, `Kemarin`, `Bulan Ini`), manual `Sinkronisasi POS` button (`index.tsx:659-668`), `Export Excel`, `Cetak PDF`.
- **3 Tabs** (`index.tsx:745-757`):
  1. **`tutup-kasir` (Tutup Kasir Harian & Rekonsiliasi)** (`index.tsx:775-1066`):
     - **4 KPI Cards** (`index.tsx:778-808`): `Total Omzet` (+ count transaksi), `Uang Tunai Kasir` (`paidCash`), `Potong Simpanan` (`paidDeposit`), `Bon Toko / Piutang` (`paidCredit`).
     - **Table 1 — Riwayat Sesi Shift & Rekonsiliasi Kasir** (`index.tsx:811-913`): Columns `No. Shift`, `Waktu Buka / Tutup`, `Kasir`, `Modal Awal`, `Penjualan Tunai` (shows `Real-time (Sesi Aktif)` for open shifts), `Uang Fisik (Actual)`, `Selisih Kas`, `Status`, `Catatan`, `Aksi` (`Z-Report` modal button).
     - **Table 2 — Log Transaksi Penjualan** (`index.tsx:916-1064`): Actions `Import Excel (.xlsx)` & `Export Excel (.xlsx)`. Columns `Tgl Pembukuan / Waktu`, `No. Nota` (clickable to open `SaleReceiptModal`), `Kasir`, `Pembeli`, `Total`, `Tunai`, `Simpanan`, `Bon Toko`, `Aksi` (`Detail / Struk`), plus `tfoot` `TOTAL REKONSILIASI` (`index.tsx:1049-1060`).
  2. **`terlaris` (Produk Terlaris & Margin Laba)** (`index.tsx:1071-1170`):
     - **Top 3 Fast-Mover Showcase Cards** (`index.tsx:1074-1110`): `name`, `category`, `qty`, `omzet`, `margin %`.
     - **Ranking Table** (`index.tsx:1113-1168`): `#`, `SKU`, `Nama Produk`, `Kategori`, `Qty`, `Omzet`, `HPP Modal`, `Laba Kotor`, `Margin %`.
  3. **`stok` (Status Stok & Valuasi Gudang)** (`index.tsx:1175-1318`):
     - **3 KPI Cards** (`index.tsx:1178-1218`): `Valuasi Aset Toko (HPP)` (+ count SKU aktif), `Potensi Penjualan (Retail)` (+ `Laba bruto`), `Stok Kritis Butuh Restock` (`kritisCount`).
     - **Table — Inventori Produk & Peringatan Stok Buffer** (`index.tsx:1221-1316`): Client-paginated (`outOfStockPage`, `outOfStockPageSize`) list of out-of-stock products (`stock <= 0`).
- **Modals**:
  - **Z-Report Modal** (`index.tsx:1324-1425`): Renders `<ZReportSlip>` using `selectedShiftForZReport` (no extra API call).
  - **Import Riwayat Penjualan (.xlsx) Modal** (`index.tsx:1437-1988`): Uses `parseHistoricalSalesExcel` (`retailImporter.ts`), `checkDuplicateHistoricalSalesInvoices` (`POST /api/reports/retail/import-sales/check-duplicates`), `exportMarkedImportAnalysisExcel`, and `importHistoricalSalesBatch` (`POST /api/reports/retail/import-sales`), then calls `loadRetailReport(false)` (`index.tsx:606`).
  - **SaleReceiptModal** (`index.tsx:1990-1997`): Opens with `selectedSaleId`.

### 1.3 Current API Calls & Identified Bottlenecks (Critical Findings)
On mount AND every `startDate`/`endDate` change, `loadRetailReport` (`index.tsx:244-282`) fires **4 parallel HTTP requests** unconditionally (even for inactive tabs!):
1. `getEndOfDayReport(startDate, endDate)` → `GET /api/reports/retail?section=eod&start_date=...&end_date=...` (`retail-report.service.ts:202-227`)
   - **Massive Read Waste**: Backend `fetchEodReport` (`functions/api/reports/retail.ts:283-316`) runs **3 queries**: `sales`, **ALL raw `sale_items` joined with `sales` & `products`**, AND `fetchShiftsWithLiveSales`!
   - **Verified Unused**: Neither `laporan-retail/index.tsx`, nor `src/utils/retailExporter.ts` (`exportRetailReportToPdf` lines 74-123, `exportRetailToExcel` lines 290-364, `exportSalesLogToExcel` lines 465-513), nor `src/services/savingsMatrixService.ts:2298-2343` reads `t.sale_items`!
   - **Backwards Compatibility Note**: `savingsMatrixService.ts:2303` calls `/api/reports/retail?section=eod&start_date=2020-01-01&end_date=...` and only accesses `transactions` (`id`, `member_id`, `paid_deposit`, `invoice_number`/`sale_number`, `created_at`, `transaction_date`, `cashier_id`, `cashier_name`, `pengelola?.nama`). Adding `include_items=0` (or defaulting `section=eod` to omit `sale_items` unless `include_items=1` is passed) is safe — verify `src/services/retailReport.test.ts` expectations!
2. `getFastMovingProducts(startDate, endDate)` → `GET /api/reports/retail?section=fast_moving&start_date=...&end_date=...` (`retail-report.service.ts:230-246`)
   - Loaded eagerly on initial mount even though Tab 2 (`terlaris`) is not active. Can be lazy-loaded when Tab 2 is opened (or on `Export Excel`) and cached per period in IndexedDB!
3. `getStockValuation()` → `GET /api/reports/retail?section=stock_valuation` (`retail-report.service.ts:249-270`)
   - **100% Redundant D1 Read**: Queries `products WHERE is_active = 1` from D1 every time the date range changes!
   - **Reusable Shared Cache**: `loadSyncedProductsCatalog({ activeOnly: true })` (`src/services/productService.ts:248-290`) ALREADY maintains the full `'products'` table in `masterSyncCache.ts` IndexedDB with delta sync (`updated_after`). Computing `StockValuation` in-memory from `loadSyncedProductsCatalog({ activeOnly: true })` using the exact same guardrail constants (`MAX_REASONABLE_STOCK`, `MAX_REASONABLE_UNIT_PRICE`, `MAX_SINGLE_ITEM_VALUATION` in `retail-report.service.ts:99-101`) eliminates D1 reads completely when `'products'` is warm!
4. `getShiftReconciliationReport(startDate, endDate)` → `GET /api/reports/retail?section=shifts&start_date=...&end_date=...` (`retail-report.service.ts:172-199`)
   - **Duplicate Query**: `section=eod` ALREADY executes `fetchShiftsWithLiveSales` (`functions/api/reports/retail.ts:315`), so calling `section=shifts` alongside `section=eod` queries `cashier_shifts` + shift `sales` **twice** on every load!

### 1.4 `SaleReceiptModal.tsx` Receipt Loading
- `SaleReceiptModal.tsx:312-335` calls `getSaleReceiptDetail(saleId)` (`retail-report.service.ts:525-537`) → `GET /api/pos/sales/:id` every time the modal opens for any `saleId`.
- Zero client-side caching: re-opening the same receipt repeats 4 D1 queries (`sales`, `sale_items`, `anggota`, `users`, plus optional `flexible_credits`).
- Completed POS sales receipts are **immutable** (never edited after checkout), making them ideal for a **Lazy Receipt Cache** in IndexedDB (fetched once on first click → cached → instant `INDEXEDDB_CACHE` hit on subsequent opens).

### 1.5 POS Checkout & Import Integration
- **POS Checkout**: `POST /api/pos/checkout` (`functions/api/pos/checkout.ts:1020-1048`) returns `sale_id`, `sale_number`, `transaction_date`, `period_year`, `period_month`, `subtotal`, `discount`, `total_amount`, `paid_cash`, `paid_deposit`, `paid_credit`, `change`, `payment_scheme`, `shift_id`, `updated_products`, and optional `flexible_credit` + `credit_due_date`.
  - `src/services/posCheckoutService.ts:410-453` updates local active shift cash sales (`syncLocalActiveShiftCashSales`), patches `member_deposits` (`patchMemberBelanjaCacheAfterCheckout`), and patches `flexible_credits` (`patchFlexibleCreditCacheAfterPosCheckout`).
  - `src/pages/pos/index.tsx:435` patches `'products'` stocks via `patchCachedProductStocks(deductItems)`.
  - **Phase 122 Hook Opportunity**: After `processCheckout` succeeds (or via `patchRetailCacheAfterCheckout`), we can optionally prepend/patch the new sale into any cached period covering `transaction_date` (or invalidate/mark stale `fast_moving` for that period) AND pre-seed the lazy receipt cache if desired — or rely on `created_after` delta sync on next visit to `/admin/laporan-retail` (zero stale risk!).
- **Historical Sales Import**: `importHistoricalSalesBatch` (`retail-report.service.ts:363-481`) chunks max 250 items / 200 invoices to `POST /api/reports/retail/import-sales`. When `createdProducts > 0`, it already calls `invalidateMasterCache('products')` (`retail-report.service.ts:460-462`).
  - **Phase 122 Hook Requirement**: After `importHistoricalSalesBatch` imports `importedInvoices > 0`, it MUST invalidate affected period caches in `retailReportCache` (since historical imported rows have `created_at = now` for backdated `transaction_date`s, invalidating or forcing delta sync ensures `eod` and `fast_moving` immediately reflect imported invoices).

---

## 2. Backend Endpoints & D1 Schema / Indexes

### 2.1 Backend Endpoints Summary
| Endpoint | File | Lines | `audit_logs` Writes |
|----------|------|-------|---------------------|
| `GET /api/reports/retail` | `functions/api/reports/retail.ts` | 1-647 | **0** |
| `GET /api/pos/sales/:id` | `functions/api/pos/sales/[id].ts` | 1-201 | **0** |
| `GET/POST/PATCH /api/pos/shifts` | `functions/api/pos/shifts.ts` | 1-563 | `POST` (OPEN_SHIFT, L424) & `PATCH` (CLOSE_SHIFT, L550) only; `GET` = **0** |
| `POST /api/pos/checkout` | `functions/api/pos/checkout.ts` | 1-1049 | **0** |
| `POST /api/reports/retail/import-sales` | `functions/api/reports/retail/import-sales.ts` | 1-459 | **0** (explicitly documented L257) |

**Constraint Verification**: None of the read endpoints (`GET /api/reports/retail`, `GET /api/pos/sales/:id`) write to `audit_logs`. Phase 122 adds **0** `audit_logs` writes.

### 2.2 Exact D1 Table Schemas & Indexes (Verified via `migrations/` & `--local` `PRAGMA index_list`)
Source: `migrations/0003_pos_cashflow_closing.sql:215-276` & `migrations/0009_d1_index_optimization.sql:4` (no `ALTER TABLE` exists on these tables across all migrations `0001`–`0020`).

1. **`sales`** (exact table name: `sales`)
   - Key temporal columns: `transaction_date TEXT NOT NULL DEFAULT (date('now'))`, `period_year INTEGER`, `period_month INTEGER`, `created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`.
   - **No `updated_at` column** (sales rows are append-only/immutable after checkout).
   - Existing indexes (confirmed on `--local` D1):
     - `idx_sales_transaction_date (transaction_date)` (`0003:258`)
     - `idx_sales_period_ym (period_year, period_month)` (`0003:259`)
     - `idx_sales_member_id (member_id)` (`0003:260`)
     - `idx_sales_shift_id (shift_id)` (`0003:261`)
     - `idx_sales_created_at (created_at)` (`0009:4`)

2. **`sale_items`** (exact table name: `sale_items`)
   - Columns: `id`, `sale_id`, `product_id`, `product_name`, `qty`, `price`, `buy_price`, `subtotal`, `created_at`.
   - Existing indexes (confirmed on `--local` D1):
     - `idx_sale_items_sale_id (sale_id)` (`0003:275`)
     - `idx_sale_items_product_id (product_id)` (`0003:276`)

3. **`cashier_shifts`** (exact table name: `cashier_shifts` — **NOT `pos_shifts`**!)
   - Key temporal/state columns: `opened_at TEXT NOT NULL`, `closed_at TEXT`, `status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed'))`, `created_at TEXT NOT NULL`.
   - **No `updated_at` column**. When a shift is closed (`PATCH /api/pos/shifts`, `shifts.ts:516-528`), `closed_at` is set to `new Date().toISOString()` and `status = 'closed'`, while `opened_at` and `created_at` remain unchanged.
   - Existing indexes (confirmed on `--local` D1):
     - `idx_cashier_shifts_cashier_status (cashier_id, status)` (`0003:231`)
     - `idx_cashier_shifts_opened_at (opened_at DESC)` (`0003:232`)

### 2.3 `--local` D1 `EXPLAIN QUERY PLAN` Findings (Crucial for Delta Sync!)
Tested directly against local D1 (`siskop-db`):

1. **Naive `sales` delta query** (`WHERE s.transaction_date BETWEEN ? AND ? AND s.created_at > ? ORDER BY s.transaction_date DESC, s.created_at DESC`):
   - Plan: `SEARCH s USING INDEX idx_sales_transaction_date (transaction_date>? AND transaction_date<?)` + `USE TEMP B-TREE FOR LAST TERM OF ORDER BY`.
   - **Problem**: Scans ALL sales in the date range even if `created_at > ?` matches 0 rows!
2. **Optimized `sales` delta query** (`WHERE s.created_at > ? AND +s.transaction_date BETWEEN ? AND ? ORDER BY s.created_at ASC`):
   - Plan: **`SEARCH s USING INDEX idx_sales_created_at (created_at>?)`** — **0 temp B-tree, 0 full date-range scan, 0 new migration required for `sales`!**
   - Unary `+s.transaction_date` prevents SQLite from choosing `idx_sales_transaction_date`, and `ORDER BY s.created_at ASC` aligns with `idx_sales_created_at`. Client merges delta rows into cached period array and sorts by `(transaction_date DESC, created_at DESC)` in memory.
3. **`cashier_shifts` query**:
   - Current query (`retail.ts:144-168`) uses `OR` across `opened_at`, `closed_at`, and `EXISTS (SELECT 1 FROM sales ...)`, producing `SCAN cs USING INDEX idx_cashier_shifts_opened_at`.
   - For delta sync on `cashier_shifts`: because `closed_at` changes when an open shift closes and open shifts have live `cash_sales` updates, a delta shift refresh should fetch shifts matching `cs.status = 'open' OR cs.opened_at > ? OR (cs.closed_at IS NOT NULL AND cs.closed_at > ?)` (scoped to the period or merged by `id`). Because `cashier_shifts` is small (~1-2 rows/day), `section=eod` with `created_after` can either include updated/open shifts in the delta response (eliminating the separate `section=shifts` request!) or refresh shifts only when `hasOpenShift || deltaSales.length > 0 || manualSync`.
   - Optional index migration (`0021_idx_cashier_shifts_closed_at.sql` on `cashier_shifts(closed_at)`) is NOT strictly required for correctness (and remember: remote migrations remain unapplied until explicit user approval), though `idx_sales_created_at` already exists in `0009`.

---

## 3. Existing IndexedDB Cache & DataOrigin Patterns

### 3.1 `src/utils/masterSyncCache.ts` Architecture & Logout Purge
- DB: `MASTER_SYNC_DB_NAME = 'siskop_master_cache_v1'`, `MASTER_SYNC_DB_VERSION = 1`, single object store `MASTER_SYNC_STORE_NAME = 'master_tables'` (`keyPath: 'tableName'`).
- `clearAllMasterSyncCache()` (`masterSyncCache.ts:1178-1194`) is invoked on logout, session expiry, unauthorized 401, and account switch across `src/contexts/AuthContext.tsx` (lines 84, 88, 112, 120, 146, 170, 223, 237, 253) and in 20+ test suites.
- **Recommended Cache Architecture (Separate IDB Helper Wired into `clearAllMasterSyncCache`)**:
  - Create a dedicated helper `src/utils/retailReportCache.ts` with its own IndexedDB database (`RETAIL_REPORT_CACHE_DB_NAME = 'siskop_retail_report_cache_v1'`, `DB_VERSION = 1`) and two object stores:
    1. `period_eod` (`keyPath: 'periodKey'`, e.g., `${startDate}__${endDate}__${cashierId || 'all'}`): stores `{ periodKey, startDate, endDate, cashierId, transactions, shifts, lastCreatedAt, syncedAt, lastCheckedAt, fastMoving?, fastMovingSyncedAt? }` (with LRU eviction cap, e.g. max 12 periods, so IDB doesn't grow unbounded).
    2. `receipt_details` (`keyPath: 'saleId'`): stores `{ saleId, receipt: SaleReceiptDetail, cachedAt }` (with LRU cap, e.g. max 100 receipts).
  - Include an in-memory `Map` fallback (same pattern as `masterSyncCache.ts`) for environments without `indexedDB` (Vitest/SSR/incognito).
  - Wire `clearAllRetailReportCache()` inside `clearAllMasterSyncCache()` (`masterSyncCache.ts:1178-1194`) so logout/session-expiry/tests automatically purge all retail report & receipt PII caches without bumping `MASTER_SYNC_DB_VERSION` (avoiding `onupgradeneeded` multi-tab version-change hazards!).

### 3.2 Option B 3-Layer `DataOrigin` Coloring (`src/utils/dataOrigin.ts` & `src/components/common/DataOriginScope.tsx`)
- Current `LaporanRetail` (`src/pages/admin/laporan-retail/index.tsx:633`) wraps the **entire page** in `<DataOriginScope origin="D1_LIVE">`, causing everything to inherit green `D1_LIVE`.
- **Target Phase 122 Option B Pattern**:
  - Remove the page-wide `<DataOriginScope origin="D1_LIVE">` wrapper so static labels, headings, toolbar, and table headers stay neutral/Black (`#000000`).
  - Tag each row with `markDataOrigin(row, 'INDEXEDDB_CACHE')` when loaded from IndexedDB and `markDataOrigin(row, 'D1_LIVE')` when freshly fetched or merged via delta (`created_after`).
  - Wrap table `<tr>` elements in `<DataOriginScope as="tr" source={row}>` for:
    - Riwayat Sesi Shift (`shiftHistory.map`)
    - Log Transaksi Penjualan (`eodData.transactions.map`)
    - Produk Terlaris (`fastMoving.map`)
    - Stok Habis (`paginatedOutOfStockProducts.map` — inherits per-row origin from `loadSyncedProductsCatalog()`)
  - Wrap memory-computed KPI values & table footer totals in `<DataOriginValue origin="VIRTUAL_COMPUTED">` (renders dark purple `#6d28d9`):
    - Tab 1 KPI cards (`Total Omzet`, `paidCash`, `paidDeposit`, `paidCredit`, transaction count) & `tfoot` `TOTAL REKONSILIASI`
    - Tab 3 KPI cards (`Valuasi Aset Toko`, `Potensi Penjualan`, `Laba Bruto`, `Stok Kritis`, active SKU count)
  - In `SaleReceiptModal.tsx`: wrap dynamic receipt values / item rows with `<DataOriginScope source={detail}>` so first fetch from `GET /api/pos/sales/:id` renders `D1_LIVE` (green) and subsequent cached opens render `INDEXEDDB_CACHE` (black).

---

## 4. Verification & Constraints Checklist
- **D1 Remote Ban**: NEVER run any `--remote` wrangler command; `--local` only.
- **Zero `audit_logs` Writes**: Confirmed 0 writes in all Phase 122 changes.
- **Test & Build Commands** (verified in `package.json:9-18` & `scripts/validate-all.ps1`):
  - `npx vitest run` (`npm test`)
  - `npx tsc --noEmit` (`npm run typecheck`)
  - `npx tsc -p functions/tsconfig.json --noEmit` (`npm run typecheck:functions`)
  - `npm run build` (`vite build`)
  - `.\scripts\validate-all.ps1`

## 5. Recommended Plan Boundaries (3 Atomic Plans / Waves)
1. **Plan 122.1 (Backend Delta Sync & Lightweight EOD)**:
   - Update `functions/api/reports/retail.ts`:
     - Support `created_after` query param on `section=eod` using `WHERE s.created_at > ? AND +s.transaction_date BETWEEN ? AND ? ORDER BY s.created_at ASC` (verified `SEARCH s USING INDEX idx_sales_created_at`).
     - Stop fetching raw `sale_items` on `section=eod` by default (keep opt-in `include_items=1` if ever needed; return `sync_mode: 'full' | 'delta'` and `max_created_at` cursor).
     - Return `shifts` in `section=eod` (for delta mode, refresh only `status = 'open'` or shifts with `opened_at > created_after` / `closed_at > created_after` so open shifts stay accurate and closed shifts update).
   - Add backend Vitest unit tests verifying `created_after` delta SQL, `0` `sale_items` queries on lightweight EOD, `0` `audit_logs` writes, and backwards compatibility with `savingsMatrixService.ts`.
2. **Plan 122.2 (Period-Scoped IndexedDB Cache, Lazy Receipt Cache, & Service Layer)**:
   - Create `src/utils/retailReportCache.ts` (`period_eod` + `receipt_details` stores, LRU caps, memory fallback, `clearAllRetailReportCache()`).
   - Wire `clearAllRetailReportCache()` into `clearAllMasterSyncCache()` (`src/utils/masterSyncCache.ts`).
   - Update `src/services/retail-report.service.ts`:
     - Add `loadSyncedRetailEod(startDate, endDate, options)` with period-scoped cache + 15s cooldown + `created_after` delta merge + in-memory KPI recalculation + per-row `WeakMap` `DataOrigin` tagging.
     - Add `loadSyncedFastMovingProducts(startDate, endDate, options)` with period-scoped cache (invalidated when EOD delta adds new sales or after historical import).
     - Compute `getSyncedStockValuation()` in-memory from `loadSyncedProductsCatalog({ activeOnly: true })` (0 D1 reads when `'products'` is warm).
     - Update `getSaleReceiptDetail(saleId, options)` to use lazy `receipt_details` cache (`D1_LIVE` on miss, `INDEXEDDB_CACHE` on hit).
     - Invalidate `retailReportCache` after `importHistoricalSalesBatch` imports > 0 invoices (and optionally patch/invalidate after `processCheckout` in `posCheckoutService.ts`).
   - Add unit tests in `src/utils/retailReportCache.test.ts` and `src/services/retailReport.test.ts`.
3. **Plan 122.3 (UI Migration & Option B 3-Layer DataOrigin Coloring)**:
   - Refactor `src/pages/admin/laporan-retail/index.tsx`:
     - Remove duplicate `getShiftReconciliationReport` call on load (use `eod.shifts`).
     - Lazy-load Tab 2 (`terlaris`) only when active (or on `Export Excel`), and compute Tab 3 (`stok`) from `loadSyncedProductsCatalog`.
     - Wire `Sinkronisasi POS` button to trigger delta sync (`forceDeltaCheck: true`) instead of full reload.
     - Apply Option B 3-layer `DataOrigin` coloring (remove outer `D1_LIVE` scope, wrap `<tr>` with `<DataOriginScope as="tr" source={row}>`, wrap computed KPIs/totals with `<DataOriginValue origin="VIRTUAL_COMPUTED">`).
   - Update `src/components/admin/SaleReceiptModal.tsx` to wrap dynamic receipt details in `<DataOriginScope source={detail}>`.
   - Add/update UI tests and run full verification (`vitest`, `tsc`, `tsc -p functions/tsconfig.json`, `npm run build`, `validate-all.ps1`).
