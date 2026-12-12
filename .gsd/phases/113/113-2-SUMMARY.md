---
phase: 113
plan: 2
completed_at: 2026-12-12T04:26:00Z
---

# Summary: Plan 113.2 — Inventory/Procurement/Opname/Retail-Import `'products'` Sync Hooks & Backend Tests

## Results
- 3/3 tasks completed atomically with per-task commits (`f049c983`, `4d9c6858`, `9bd4abf8`)
- All inventory, stock movement, purchase return, stock opname, retail sales import, and expired-parked-note cleanup endpoints now conditionally bump `'products'` in `sync_versions` once per request only when product rows or stock actually change
- `functions/api/pos/checkout.ts` and `functions/api/pos/parked-notes.ts` remain untouched with zero `sync_versions` / `bumpSyncVersion` references
- `npx vitest run functions/` passed all 8 test files (73/73 tests, including 14 new tests in `productsMutationHooks.test.ts` and 12 in `mutationHooks.test.ts`), and `npx tsc -p functions/tsconfig.json --noEmit` exited 0

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Wire `'products'` sync bumps into `stock-movements.ts` and `pos/settings.ts` (`cleanup_expired`) | `f049c983` | ✅ |
| 2 | Wire `'products'` sync bumps into `purchase-returns`, `stock-opname/tasks`, and `retail/import-sales` | `4d9c6858` | ✅ |
| 3 | Add backend test suite `productsMutationHooks.test.ts` verifying all mutators and POS exclusions | `9bd4abf8` | ✅ |

## Deviations Applied
- [Rule 3 - Blocking] In `functions/api/reports/retail/import-sales.ts`, imported `bumpSyncVersion` from `'../../../lib/syncVersion'` instead of the plan's `'../../lib/syncVersion'` because the handler resides under `functions/api/reports/retail/` (matching existing imports in that file).

## Deferred
None.

## Files Changed
- `functions/api/products/stock-movements.ts` — Added `await bumpSyncVersion(env.DB, 'products')` once after `executeChunkedBatch` + `safeRecalculateDashboardMetrics` in Case 1 (`restock`/`purchase`), and conditionally pushed `bumpSyncVersionStmt(env.DB, 'products')` into `case2Statements` when `qtyIn > 0 || qtyOut > 0` in Case 2 (`adjustment`/`return`/`opname`).
- `functions/api/pos/settings.ts` — Added `await bumpSyncVersion(context.env.DB, 'products')` inside `action === 'cleanup_expired'` only when `cleanedCount > 0 && restockByProduct.size > 0`; left `reset_history` untouched (0 bumps).
- `functions/api/purchase-returns/index.ts` — Pushed `bumpSyncVersionStmt(env.DB, 'products')` inside `buildAtomicBatchStatements` so stock deduction, return creation, fiscal dirty-flag, and `'products'` sync bump commit atomically.
- `functions/api/purchase-returns/[id]/complete.ts` — Conditionally pushed `bumpSyncVersionStmt(env.DB, 'products')` into `statements` when `returnItems.length > 0 && totalRestockedQty > 0` before `env.DB.batch(statements)`.
- `functions/api/stock-opname/tasks.ts` — Pushed `bumpSyncVersionStmt(env.DB, 'products')` inside `if (appliedDelta !== 0)` in `resolve_task`; skipped on `appliedDelta === 0` (`use_system`) and `resolve_bulk_zero`.
- `functions/api/reports/retail/import-sales.ts` — Added `if (createdProducts > 0) { await bumpSyncVersion(env.DB, 'products'); }` after `executeChunkedBatch(env.DB, writeStmts, D1_WRITE_BATCH_SIZE)`.
- `functions/api/sync/productsMutationHooks.test.ts` — Created 14-test backend unit suite using `makeMockDb` + `getSyncBumps()` covering `POST /api/products` (single-create `{ product, sync_version }`, >50-row bulk import, `bulk_set_stock`, `delete_all`), `PUT`/`DELETE /api/products/:id`, `/api/products/categories`, `/api/products/stock-movements`, `/api/pos/settings`, `/api/purchase-returns` & `[id]/complete`, `/api/stock-opname/tasks`, `/api/reports/retail/import-sales`, and verifying 0 sync bumps in `POST /api/pos/checkout` and `GET`/`POST`/`DELETE /api/pos/parked-notes`.

## Verification
- `npx vitest run functions/api/sync/productsMutationHooks.test.ts functions/api/sync/mutationHooks.test.ts`: ✅ Passed (2 test files, 26/26 tests)
- `npx tsc -p functions/tsconfig.json --noEmit`: ✅ Passed (exit code 0)
- `npx vitest run functions/`: ✅ Passed (8 test files, 73/73 tests)
- `Select-String -Path "functions/api/pos/checkout.ts","functions/api/pos/parked-notes.ts" -Pattern "sync_versions|bumpSyncVersion"`: ✅ Passed (0 matches)
