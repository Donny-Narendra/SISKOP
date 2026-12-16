---
phase: 121
plan: 2
completed_at: 2026-12-16T17:23:00Z
---

# Summary: Plan 121.2 — Shared `'purchases'` IndexedDB Delta Cache, In-Place Row Patching, & Purchase Service Integration

## Results
- 3/3 tasks completed atomically (`7602913d`, `915d6960`, `df391473`)
- Registered `'purchases'` in `src/utils/masterSyncCache.ts` with delta sync, `getCachedMasterSnapshot`, and shared `patchCachedDeltaRows` / `writePatchedDeltaEntry` in-place patching
- Wired `loadSyncedPurchaseHistory`, `normalizePurchaseRow` (preserving per-row `WeakMap` `DataOrigin` tags), dual-store in-place restock patching (`'products'` + `'purchases'`), and cache-first invoice checks in `purchaseInvoiceService.ts` and `purchaseService.ts`
- All targeted Vitest suites (`113` tests across `6` test files) and `npx tsc --noEmit` passed with exit code 0

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Extend `masterSyncCache.ts` with `'purchases'` delta sync, `getCachedMasterSnapshot`, and `patchCachedPurchaseRows` | `7602913d` | ✅ |
| 2 | Wire `loadSyncedPurchaseHistory`, dual-store in-place restock patching, and zero-read invoice checks in `purchaseInvoiceService.ts` and `purchaseService.ts` | `915d6960` | ✅ |
| 3 | Add unit tests in `masterSyncCache.test.ts`, `purchaseInvoiceService.test.ts`, and `purchaseService.test.ts` | `df391473` | ✅ |

## Deviations Applied
None — executed as planned.

## Files Changed
- `src/utils/masterSyncCache.ts` — Added `'purchases'` to `SyncMasterTable` and `MASTER_SYNC_TABLE_CONFIGS`; exported `MasterCacheEntry`, `getCachedMasterSnapshot`, `syncPurchasesDeltaCache`, and `patchCachedPurchaseRows` (default `prependNew: true`, preserving `lastSyncedAt` strictly); extracted shared `writePatchedDeltaEntry` and `patchCachedDeltaRows` helpers used by `patchCachedProductRows`, `patchCachedPurchaseRows`, `patchCachedProductStocks`, and `removeCachedProductRows`.
- `src/services/purchaseInvoiceService.ts` — Extended `RestockItem` and `FakturPembelian` with optional metadata fields; exported `PurchaseDeltaSyncOptions`, `normalizePurchaseRow` (preserving per-row `WeakMap` `DataOrigin`), `fetchFullPurchasesMeta`, `fetchPurchasesDelta`, `loadSyncedPurchaseHistory`, and `catatRestockFakturWithDetails`; updated `getFakturPembelian` to delegate to `loadSyncedPurchaseHistory` with `mockFakturList` fallback; updated `catatRestockFaktur` / `catatRestockFakturWithDetails` to patch `'products'` (preferring `res.updated_products` over `res.products`, falling back to `invalidateMasterCache('products')`) and `'purchases'` (via `patchCachedPurchaseRows`, never invalidating `'purchases'`); updated `generateNextPurchaseInvoiceNumber` and `isPurchaseInvoiceNumberExists` to resolve via `knownPurchases` or `getCachedMasterSnapshot('purchases')` first.
- `src/services/purchaseService.ts` — Updated `updatePurchaseInvoice` to patch `'purchases'` in-place via `patchCachedPurchaseRows` (tagged `D1_LIVE`, preserving `lastSyncedAt`) and `'products'` via `patchCachedProductRows` when product payloads are present, keeping existing validation and `fallbackUpdatePurchaseInvoice` behavior intact.
- `src/utils/masterSyncCache.test.ts` — Added `'purchases' delta sync & in-place row patching` tests verifying config registration, cold load, 15s cooldown hit, 0-row and multi-row delta merge with per-row `DataOrigin` tags, and `patchCachedPurchaseRows` prepend/update without advancing `lastSyncedAt`.
- `src/services/purchaseInvoiceService.test.ts` — Added `clearAllMasterSyncCache()` isolation in `beforeEach`/`afterEach` plus tests for `normalizePurchaseRow`, `loadSyncedPurchaseHistory` delta sync, `catatRestockFakturWithDetails` dual-store patching (`updated_products` + `purchase`), and zero-network invoice helpers (`knownPurchases` & warm cache).
- `src/services/purchaseService.test.ts` — Added `clearAllMasterSyncCache()` isolation in `beforeEach`/`afterEach` plus test verifying `updatePurchaseInvoice` patches warm `'purchases'` IndexedDB cache in-place without advancing `lastSyncedAt`.

## Verification
- `npx vitest run src/utils/masterSyncCache.test.ts`: ✅ `36 passed (36)`
- `npx vitest run src/services/purchaseInvoiceService.test.ts`: ✅ `17 passed (17)`
- `npx vitest run src/services/purchaseService.test.ts`: ✅ `23 passed (23)`
- `npx vitest run src/services/productInvalidationHooks.test.ts`: ✅ `12 passed (12)`
- `npx vitest run src/services/productService.test.ts`: ✅ `8 passed (8)`
- `npx vitest run src/services/koperasiService.test.ts`: ✅ `17 passed (17)`
- `npx tsc --noEmit`: ✅ Exited 0

## Deferred
- Migrating `src/pages/admin/ManajemenPembelian.tsx` to shared `'products'` & `'purchases'` IndexedDB delta cache, in-place UI updates, 3-layer Option B `DataOrigin` coloring, and `ManajemenPembelian.test.tsx` (Plan 121.3 / Wave 3).
- Remote D1 migrations (`0014`–`0020`) remain strictly unapplied pending explicit user approval.
