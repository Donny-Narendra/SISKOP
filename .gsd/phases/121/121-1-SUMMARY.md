---
phase: 121
plan: 1
completed_at: 2026-12-16T17:17:00Z
---

# Summary: Plan 121.1 — Migration `0020_idx_purchases_updated_at.sql`, Backend Purchase Delta Sync, & Restock Payload

## Results
- 3/3 tasks completed atomically (`1d645c39`, `b91ed240`, `bcf353d6`)
- Local D1 migration `0020_idx_purchases_updated_at.sql` applied strictly to `siskop-db --local` (0 `--remote` calls)
- All backend Vitest suites (`46` tests across `5` files) and `npx tsc -p functions/tsconfig.json --noEmit` passed with 0 errors

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Create migration `0020_idx_purchases_updated_at.sql`, apply locally, and whitelist `'purchases'` in `syncVersion.ts` | `1d645c39` | ✅ |
| 2 | Enhance `GET`/`POST /api/products/stock-movements` for purchases delta sync, chunked `purchase_items` lookup, and `updated_products` + `purchase` payload | `b91ed240` | ✅ |
| 3 | Add backend unit tests in `functions/api/products/stock-movements.test.ts` and verify regression suites | `bcf353d6` | ✅ |

## Deviations Applied
- `[Rule 3 - Blocking]` Updated `functions/lib/syncVersion.test.ts` alongside `functions/api/sync/versions.test.ts` in Task 1 because `syncVersion.test.ts` asserts the exact list in `ALLOWED_SYNC_TABLES` (now 9 tables with `'purchases'`) and `parseSyncTablesParam` defaults.

## Files Changed
- `migrations/0020_idx_purchases_updated_at.sql` — Created `idx_purchases_updated_at` on `purchases (updated_at)` and idempotently seeded `'purchases'` in `sync_versions` via `INSERT OR IGNORE`.
- `functions/lib/syncVersion.ts` — Whitelisted `'purchases'` in `SyncMasterTable` and `ALLOWED_SYNC_TABLES`.
- `functions/api/sync/versions.test.ts` — Updated default all-tables test to expect all 9 whitelisted tables including `'purchases'`.
- `functions/lib/syncVersion.test.ts` — Updated `ALLOWED_SYNC_TABLES`, `isAllowedSyncTable`, and `parseSyncTablesParam` tests for `'purchases'`.
- `functions/api/products/stock-movements.ts` — Added `readPurchasesSyncVersion` and `computeMaxUpdatedAt`; upgraded `GET ?mode=purchases` to support validated `?updated_after=<ISO>` with unwrapped `pu.updated_at > ?` and chunked `WHERE pi.purchase_id IN (...)` (`<= 80` params, 0 `purchase_items` queries when empty); upgraded `POST` Case 1 to return `updated_products`, `products`, `purchase` (with `items`, `created_at`, `updated_at`), `sync_version`, and `purchases_sync_version` with uniform `nowIso`, 0 `audit_logs` writes, and 0 `sync_versions` bumps.
- `functions/api/products/stock-movements.test.ts` — Added 7 deterministic tests covering 401 guard, full mode & chunked 85-row `IN` lookup, 400 validation, delta `?updated_after=` with 0-row short-circuit, and `POST` Case 1 payload + zero-`audit_logs` / zero-`sync_versions` invariants.

## Verification
- `npx wrangler d1 migrations apply siskop-db --local`: ✅ Applied `0020_idx_purchases_updated_at.sql` (3 commands executed successfully)
- `npx wrangler d1 execute siskop-db --local --command "SELECT name, tbl_name, sql FROM sqlite_master WHERE type='index' AND name='idx_purchases_updated_at';"`: ✅ Confirmed `idx_purchases_updated_at` on `purchases (updated_at)`
- `npx wrangler d1 execute siskop-db --local --command "SELECT table_name, version FROM sync_versions WHERE table_name='purchases';"`: ✅ Confirmed `purchases` row at `version: 1`
- `npx vitest run functions/api/products/stock-movements.test.ts`: ✅ `7 passed (7)`
- `npx vitest run functions/api/sync/productsMutationHooks.test.ts`: ✅ `14 passed (14)`
- `npx vitest run functions/api/sync/versions.test.ts`: ✅ `7 passed (7)`
- `npx vitest run functions/api/products/index.test.ts`: ✅ `11 passed (11)`
- `npx vitest run functions/lib/syncVersion.test.ts`: ✅ `7 passed (7)`
- `npx tsc -p functions/tsconfig.json --noEmit`: ✅ Exited 0

## Deferred
- Frontend IndexedDB `'purchases'` delta cache + in-place row patching (Plan 121.2) and `ManajemenPembelian.tsx` migration + 3-layer Option B `DataOrigin` coloring (Plan 121.3).
- Remote D1 migration (`0020` alongside `0014`–`0019`) requires explicit user approval before running `--remote`.
