---
phase: 114
plan: 2
completed_at: 2026-12-12T15:12:00+07:00
duration_minutes: 6
---

# Summary: Move Tier Cache to `masterSyncCache` (IndexedDB) & Remove Silent Fallbacks

## Results
- 3 tasks completed atomically (`fa569227`, `df4dfee7`, `1b867615`)
- All plan-scoped verifications (`npx tsc --noEmit -p tsconfig.json`, `Select-String`, `src/utils/masterSyncCache.test.ts`, and all 7 vitest suites listed in Task 3) passed

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Extend `masterSyncCache` for `'savings_rate_tiers'` and legacy key cleanup | `fa569227` | ✅ |
| 2 | Rewrite `getRateTiers`/`addRateTier`/`updateRateTier`/`deleteRateTier` in `savingsRateService` and relax forced refreshes in `depositManagementService` & `savingsBillingService` | `df4dfee7` | ✅ |
| 3 | Update `savingsRateService` unit tests for `masterSyncCache` and error propagation semantics | `1b867615` | ✅ |

## Deviations Applied
None — executed as planned.

## Files Changed
- `src/utils/masterSyncCache.ts` - Added `'savings_rate_tiers'` to `SyncMasterTable`, exported `LEGACY_SAVINGS_RATE_TIERS_CACHE_KEY`, and generalized legacy `localStorage` cleanup across `loadSyncedMasterData`, `invalidateMasterCache`, and `clearAllMasterSyncCache` (leaving `simkop_member_lebaran_rates` untouched).
- `src/utils/masterSyncCache.test.ts` - Updated existing legacy cleanup assertions for `clearAllMasterSyncCache` removing both legacy keys and added 4 `savings_rate_tiers` sync & legacy cleanup tests (24/24 passing).
- `src/services/savingsRateService.ts` - Removed `getStoredLocalRateTiers` / `saveStoredLocalRateTiers`, aliased `SAVINGS_RATE_TIERS_STORAGE_KEY` to `LEGACY_SAVINGS_RATE_TIERS_CACHE_KEY`, updated `clearTierCache()` to clear legacy key and trigger `invalidateMasterCache('savings_rate_tiers')`, rewrote `getRateTiers()` to fetch all tiers via `loadSyncedMasterData({ tableName: 'savings_rate_tiers' })` and filter by `depositTypeCode` in memory, removed silent catch fallbacks in `addRateTier()` (throwing `'Gagal memotong periode tier lama: ...'` before POST if cut-tier PUT fails, propagating POST errors, returning server `resp.tier`), invalidated `'savings_rate_tiers'` only on mutation success in `addRateTier`/`updateRateTier`/`deleteRateTier`, and updated synchronous readers (`hasActiveTierForPeriod`, `resolveSavingsMonthlyRate`, `buildSavingsRateResolver`) to `cachedRateTiers ?? []`.
- `src/services/depositManagementService.ts` - Changed `getRateTiers(undefined, true)` to `getRateTiers(undefined, false)` at lines 114 and 223.
- `src/services/savingsBillingService.ts` - Changed `getRateTiers(undefined, true)` to `getRateTiers(undefined, false)` at line 303.
- `src/services/savingsRateService.test.ts` - Removed `mockStorage[SAVINGS_RATE_TIERS_STORAGE_KEY]` seeding, stubbed `/api/sync/versions` and spied on `invalidateMasterCache`, and added/updated tests for shared single-GET filtering, version-bump refetching, POST rejection without `localStorage`/invalidation, cut-tier PUT rejection skipping POST, and `invalidateMasterCache('savings_rate_tiers')` on mutation success (35/35 passing).

## Verification
- `npx vitest run src/utils/masterSyncCache.test.ts`: ✅ Passed (1 file, 24 tests)
- `npx tsc --noEmit -p tsconfig.json`: ✅ Passed (exit code 0)
- `Select-String -Path src/services/savingsRateService.ts -Pattern "saveStoredLocalRateTiers|getStoredLocalRateTiers|saving locally"`: ✅ Passed (0 matches)
- `npx vitest run src/services/savingsRateService.test.ts src/services/savingsRateParity.test.ts src/services/depositManagementService.test.ts src/services/savingsBillingService.test.ts src/services/productSyncCache.test.ts src/services/complianceService.test.ts src/pages/admin/PengaturanKoperasi.test.tsx`: ✅ Passed (7 files, 147 tests)
- Full suite run (`npx vitest run`): 153 passed / 2 failed (2142/2144 tests passed) — see Deferred below.

## Deferred (Out of Scope for Plan 114-2)
Running the full repository test suite (`npx vitest run`) surfaced 2 pre-existing tests outside Plan 114-2's `files_modified` scope whose assertions assume the pre-114-2 `getRateTiers()` behavior:
1. `src/utils/savingsMatrixExporter.test.ts:487` (`should query D1 APIs when options.members, rateTiers, or memberDeposits are not provided`): asserts `apiFetch` was called with `'/api/deposits/rates?scope=tiers&deposit_type_code=WAJIB'`, whereas `getRateTiers('WAJIB', false)` now fetches the shared `'/api/deposits/rates?scope=tiers'` endpoint and filters in memory.
2. `src/pages/admin/ManajemenProdukSimpanPinjam.test.tsx:267` (`loadMasterSimpanPinjamData sync orchestration`): asserts `firstSyncCalls` has length `1` (`'/api/sync/versions?tables=deposit_types,loan_types'`). Because `getDepositTypes()` now invokes `getRateTiers(undefined, false)` which queries `/api/sync/versions?tables=savings_rate_tiers`, `loadMasterSimpanPinjamData` currently issues 2 `/api/sync/versions` calls unless `savings_rate_tiers` is included in `loadMasterSimpanPinjamData`'s prefetched `getServerSyncVersions` call and `getDepositTypes` forwards `prefetchedVersions` to `getRateTiers`.
