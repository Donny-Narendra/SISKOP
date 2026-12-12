---
phase: 113
plan: 6
completed_at: 2026-12-12T04:32:00Z
---

# Summary: Plan 113.6 — Wire `/admin/kasir` to Unified `'products'` Sync Cache, Optimistic Patches, & Non-Destructive Auto-Sync

## Results
- 3/3 tasks completed atomically with per-task commits (`41e95b6f`, `a3184451`, `8dbc21ac`)
- All verifications, backend & frontend typechecks, production Vite build, and full regression test suite passed after final edit (154 test files, 2127 tests)

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Update `QuickAddProductModal.tsx` to forward `sync_version` and add accessible `aria-label` on `ProductSearchInput` refresh button | `41e95b6f` | ✅ |
| 2 | Migrate `POSPage` (`src/pages/pos/index.tsx`) to `masterSyncCache`, combined mount prefetch, optimistic patches, and background auto-sync | `a3184451` | ✅ |
| 3 | Extend `src/pages/pos/index.test.tsx` and run full verification (`functions tsc`, frontend `tsc`, full `vitest` suite, `npm run build`) | `8dbc21ac` | ✅ |

## Deviations Applied
- [Rule 3 - Testability Helper] In Task 3, extracted and exported `submitQuickAddProduct` in `src/components/pos/QuickAddProductModal.tsx` (already in plan `files_modified`) so `src/pages/pos/index.test.tsx` executes the real `POST /api/products` -> `sync_version` extraction -> `onCreated(..., syncVersion)` -> `patchCachedMasterData('products', ..., syncVersion)` path under Node Vitest without needing `jsdom` or `@testing-library/react`.

## Deferred
None.

## Files Changed
- `src/components/pos/QuickAddProductModal.tsx` — Added optional `syncVersion?: number` third argument to `onCreated`, updated `apiFetch` response type with `sync_version?: number | null`, and extracted `submitQuickAddProduct` for direct invocation and testing.
- `src/components/pos/ProductSearchInput.tsx` — Added `aria-label="Refresh Katalog"` to the manual catalog refresh button while preserving `onRefreshCatalog` and `isRefreshingCatalog`.
- `src/pages/pos/index.tsx` — Removed `POS_CATALOG_CACHE_KEY` / `loadPosCatalogCache` / `savePosCatalogCache`; added `loadPosInitialMasterSync` (`getServerSyncVersions(['anggota', 'products'])` forwarded as `prefetchedVersions` to `loadProductCatalog` and `loadActivePosMembers`), `fetchSyncedPosCatalogData`, `executePosCatalogSync`, `resolveCatalogSyncToast`, `registerPosCatalogAutoSync` (`visibilitychange`, `window.focus`, 120s visible interval, cleanup), and `patchCachedMasterData('products', ...)` outside `setProducts` for `syncLocalCatalogStock`, `EditItemPriceModal.onSuccess`, and `QuickAddProductModal.onCreated` (passing `syncVersion`). Wired `forceRefresh: true` on manual Refresh Katalog, `handleReloadParked`, and `ParkedTransactionsModal.onClose`.
- `src/pages/pos/index.test.tsx` — Preserved all 3 existing tests (also asserting `aria-label="Refresh Katalog"`) and added 4 unit/integration tests covering combined `anggota,products` mount prefetch with zero legacy `localStorage` writes, `QuickAddProductModal` `sync_version` cache patching with zero extra `GET /api/products`, stock deduction + price edit `patchCachedMasterData` preserving zero-stock cache rows, and non-destructive background auto-sync (`source === 'cache'` silent vs `source === 'network'` info toast + re-entrancy guard + focus/visibility/120s interval registration & cleanup).

## Verification
- `npx vitest run src/pages/pos/index.test.tsx`: ✅ Passed (1 file, 7 tests)
- `npx tsc -p functions/tsconfig.json --noEmit`: ✅ Passed (exit code 0)
- `npx tsc --noEmit`: ✅ Passed (exit code 0)
- `npx vitest run`: ✅ Passed (154 files, 2127 tests)
- `npm run build`: ✅ Passed (`vite build` exit code 0)
- Legacy `siskop_pos_catalog_cache_v1` scan (`src/`, `functions/`): ✅ Verified 0 remaining references outside `src/utils/masterSyncCache.ts`, `src/utils/masterSyncCache.test.ts`, and `src/utils/retailImporter.test.ts`.
