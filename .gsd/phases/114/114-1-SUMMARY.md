---
phase: 114
plan: 1
completed_at: 2026-12-12T08:10:14Z
duration_minutes: 3
---

# Summary: Plan 114.1 — Migration 0016, `'savings_rate_tiers'` Sync Whitelist, & Atomic Tier Mutation Bumps

## Results
- 3/3 tasks completed and committed atomically
- Migration `0016_seed_savings_rate_tiers_sync_version.sql` applied to `--local` D1 only (`--remote` untouched)
- All backend TypeScript checks (`tsc -p functions/tsconfig.json --noEmit`) and Vitest suites (`functions/` — 9 files, 83 tests) passed

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Create migration 0016 and whitelist `'savings_rate_tiers'` | `f327593c` | ✅ |
| 2 | Bump `'savings_rate_tiers'` atomically on tier POST/PUT/PATCH/DELETE | `3a820315` | ✅ |
| 3 | Backend tests for tier mutation bumps | `924721cf` | ✅ |

## Deviations Applied
- **Planned Migration Numbering (`0015` → `0016`)**: As noted in `114-1-PLAN.md`, `migrations/0015_seed_products_sync_version.sql` already existed and was applied locally for Phase 113 (`products`), so the seed migration was created as `migrations/0016_seed_savings_rate_tiers_sync_version.sql` using idempotent `INSERT OR IGNORE` (never `INSERT OR REPLACE`).

## Files Changed
- `migrations/0016_seed_savings_rate_tiers_sync_version.sql` — Created idempotent seed migration inserting `('savings_rate_tiers', 1, datetime('now'))` into `sync_versions`; applied to `--local` D1.
- `functions/lib/syncVersion.ts` — Extended `SyncMasterTable` union and `ALLOWED_SYNC_TABLES` with `'savings_rate_tiers'` and updated file doc comment.
- `functions/lib/syncVersion.test.ts` — Updated 5-table assertions (`ALLOWED_SYNC_TABLES`, `parseSyncTablesParam(null | '' | '   ')`), added `parseSyncTablesParam('savings_rate_tiers')`, `isAllowedSyncTable('savings_rate_tier') === false`, and `bumpSyncVersionStmt(db, 'savings_rate_tiers')`.
- `functions/api/sync/versions.test.ts` — Updated default 5-table response assertion and added `?tables=savings_rate_tiers` (200) and typo `?tables=savings_rate_tier` (400) tests.
- `functions/api/deposits/rates.ts` — Imported `bumpSyncVersionStmt` and converted `target === 'tier'` mutations in `onRequestPost`, `handleUpdateRate` (`PUT` & `PATCH`), and `onRequestDelete` to atomic `context.env.DB.batch([stmt, bumpSyncVersionStmt(context.env.DB, 'savings_rate_tiers')])` while keeping `target === 'member_lebaran'` and validation/404 early returns untouched.
- `functions/api/sync/savingsRateTiersMutationHooks.test.ts` — Created 9 unit tests covering positive atomic 2-statement `DB.batch` sync bumps for tier `POST`/`PUT`/`PATCH`/`DELETE` and negative zero-bump cases for `member_lebaran` (`POST`/`PUT`/`DELETE`), invalid `monthly_rate: 0` (400), and unknown `id` (404).

## Verification
- `npx wrangler d1 migrations apply siskop-db --local` — ✅ Applied `0016_seed_savings_rate_tiers_sync_version.sql` locally (`2 commands executed successfully`)
- `npx wrangler d1 execute siskop-db --local --command "SELECT table_name, version FROM sync_versions WHERE table_name='savings_rate_tiers'"` — ✅ Returned `[{"table_name": "savings_rate_tiers", "version": 1}]`
- `npx vitest run functions/lib/syncVersion.test.ts functions/api/sync/versions.test.ts` — ✅ 2 test files passed (14/14 tests)
- `Select-String functions/api/deposits/rates.ts -Pattern "bumpSyncVersionStmt"` — ✅ Confirmed import at line 4 and exact 3 call sites inside `DB.batch([...])` at lines 228 (`POST`), 466 (`handleUpdateRate`), and 637 (`DELETE`)
- `npx vitest run functions/api/sync/savingsRateTiersMutationHooks.test.ts` — ✅ 1 test file passed (9/9 tests)
- `npx tsc -p functions/tsconfig.json --noEmit` — ✅ Exited with code 0
- `npx vitest run functions/` — ✅ 9 test files passed (83/83 tests)

## Deferred / Deployment Note
- Before production deployment, explicitly apply `migrations/0016_seed_savings_rate_tiers_sync_version.sql` (alongside any unapplied prior migrations) to remote D1 via `npx wrangler d1 migrations apply siskop-db --remote`.
