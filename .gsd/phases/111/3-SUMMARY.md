---
phase: 111
plan: 3
completed_at: 2026-12-12T02:25:00Z
---

# Summary: Plan 111.3 — Wire Dirty-Flag Version Hooks into `deposit_types`, `loan_types`, Bulk Imports & `members/migrate.ts`

## Results
- 3 tasks completed (`6878125a`, `4e775f3d`, `932c2ace`)
- All verifications passed (`npx vitest run functions/api/loans/products.test.ts functions/api/sync/mutationHooks.test.ts`, `npx vitest run functions/`, `npm run typecheck:functions`)
- Zero `audit_logs` writes added; zero `INSERT OR REPLACE` used

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Wire `'deposit_types'` dirty-flag bumps into `deposits/types.ts`, `deposit-types/bulk-import.ts`, and `deposits/import.ts` | `6878125a` | ✅ |
| 2 | Wire `'loan_types'` & migration dirty-flag bumps into `loans/products.ts`, `loan-types/bulk-import.ts`, and `members/migrate.ts` | `4e775f3d` | ✅ |
| 3 | Extend `products.test.ts` and add `mutationHooks.test.ts` to verify all product & migration bumps | `932c2ace` | ✅ |

## Deviations Applied
None — executed as planned.

## Files Changed
- `functions/api/deposits/types.ts` — Added `bumpSyncVersion(context.env.DB, 'deposit_types')` after `INSERT` in `onRequestPost` (skipping `alreadyExists: true`) and after `UPDATE` in `handleUpdateDepositType`; appended `bumpSyncVersionStmt(context.env.DB, 'deposit_types')` as the 3rd statement in `onRequestDelete`'s atomic `DB.batch([...])`.
- `functions/api/deposit-types/bulk-import.ts` — Added single conditional `bumpSyncVersion(context.env.DB, 'deposit_types')` after the chunked upsert loop when `imported + updated > 0`.
- `functions/api/deposits/import.ts` — Captured `seedResults` from `executeChunkedBatch(env.DB, seedTypeStatements, 60)` in `opening_balance_sync` mode and called `bumpSyncVersion(env.DB, 'deposit_types')` once only when `seededCount > 0`.
- `functions/api/loans/products.ts` — Added `bumpSyncVersion(context.env.DB, 'loan_types')` via `.run()` after `INSERT` in `onRequestPost` (skipping duplicates), after `UPDATE` in `handleUpdateLoanType`, and after both `softDeactivate` and hard-delete writes in `onRequestDelete` (keeping `db.batch()` unused so `products.test.ts` mock DB remains compatible).
- `functions/api/loan-types/bulk-import.ts` — Added single conditional `bumpSyncVersion(context.env.DB, 'loan_types')` after the chunked upsert loop when `imported + updated > 0`.
- `functions/api/members/migrate.ts` — Fast path sums `meta.changes` across `fastResults` and bumps `'anggota'` once only if `memberChanges > 0`; full path tracks `depositSeedIndices` and `loanSeedIndex` in `seedStatements` to bump `'deposit_types'` / `'loan_types'` once each only when auto-seed `changes > 0`, and tracks `memberStmtIndices` in `statements` to bump `'anggota'` once only when member upsert `changes > 0`.
- `functions/api/loans/products.test.ts` — Extended all 4 `onRequestDelete` tests with additive `sync_versions` assertions (bump on hard delete and `?soft=true`, no bump on 409 / FK conflict) and added 2 tests covering `POST` and `PUT` `sync_versions` hooks.
- `functions/api/sync/mutationHooks.test.ts` — Added 12 unit tests covering conditional `sync_versions` bumps (and 0 `audit_logs` writes) across `deposit-types/bulk-import.ts`, `loan-types/bulk-import.ts`, `deposits/types.ts`, `deposits/import.ts`, and `members/migrate.ts` (fast & full paths).

## Verification
- `npx vitest run functions/api/loans/products.test.ts functions/api/sync/mutationHooks.test.ts`: ✅ Passed (2 files, 18 tests passed)
- `npx vitest run functions/`: ✅ Passed (7 files, 57 tests passed)
- `npm run typecheck:functions`: ✅ Passed (exit code 0)
- `Get-ChildItem -Path functions -Recurse -Filter *.ts | Select-String -Pattern 'INSERT\s+OR\s+REPLACE'`: ✅ Clean (zero production occurrences; matches only existing test assertions checking absence)

## Deferred
None.
