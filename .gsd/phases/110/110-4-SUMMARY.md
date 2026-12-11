---
phase: 110
plan: 4
completed_at: 2026-12-11T06:45:00Z
duration_minutes: 5
---

# Summary: Plan 110.4 — Wire Dirty-Flag into Deposits, Lebaran Cycles, Shopping Ledger, Member Migration & Orphan Sync

## Results
- 2 tasks completed atomically with per-task commits across all 7 planned endpoints
- Zero `INSERT OR REPLACE` introduced; each mutation path emits at most 1 dirty-mark statement/call per batch or request
- `tsc -p functions/tsconfig.json --noEmit` (with `--types C:/SISKOP/node_modules/@cloudflare/workers-types` due to isolated worktree `node_modules`) passed with 0 errors across all 7 modified files

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Wire dirty-flag invalidation into Deposits, Lebaran Execute/Replay, and Shopping Ledger Sync | `993a2e12` | ✅ |
| 2 | Wire dirty-flag invalidation into Member Migration and Audit-Orphan Sync endpoints | `70b7c231` | ✅ |

## Deviations Applied
None — executed as planned. (Note: In this isolated git worktree, `node_modules/@cloudflare/workers-types` was absent so `npm run typecheck:functions` returned `TS2688`; typechecking ran directly via `./node_modules/.bin/tsc -p functions/tsconfig.json --noEmit --types C:/SISKOP/node_modules/@cloudflare/workers-types`, confirming 0 TypeScript errors with all 7 modified files included.)

## Files Changed
- `functions/api/deposits/transactions.ts` — Appended `buildMarkFiscalMonthDirtyStmt` in `onRequestPost` withdrawal `env.DB.batch`; computed earliest affected date via `pickEarliestDate` across entries, `replace_period` targets (including pre-delete `transaction_date`/`created_at`), and `onRequestDelete` `targets` (`transaction_date`, `created_at`, `for_year`/`for_month`) before appending 1 statement to `executeChunkedBatch`.
- `functions/api/deposits/import.ts` — Appended `buildMarkAllFiscalMonthsDirtyStmt` in `opening_balance_sync`; tracked earliest affected date via `pickEarliestDate` across pre-delete rows (`delete_tx_ids`, `preserveOpeningCutoff`, and full account wipe `MIN(...)` query) plus `preparedInserts` in `matrix_overwrite`, and across valid rows in default `salary_deduction` / `opening_balance` mode, appending 1 dirty statement before `executeChunkedBatch`.
- `functions/api/deposits/lebaran-cycles/execute.ts` — Computed earliest affected date across `effectiveDateOnly`, `cycle.disbursement_date`, and `cycle.cut_off_date` via `pickEarliestDate` and appended 1 `buildMarkFiscalMonthDirtyStmt` to `finalStatements` before `executeChunkedBatch`.
- `functions/api/deposits/lebaran-cycles/replay.ts` — Appended 1 `buildMarkAllFiscalMonthsDirtyStmt` before `executeChunkedBatch` (with `.run()` fallback if `statements` is empty after historical `KW-THR-` withdrawal cleanup).
- `functions/api/reports/shopping-savings-ledger.ts` — Tracked `minTxDate` via `pickEarliestDate` across synced orphan POS sales and appended 1 `buildMarkFiscalMonthDirtyStmt` before `executeChunkedBatch`.
- `functions/api/members/migrate.ts` — Tracked `minAffectedDate` across deposit `txDateYmd`, loan `loanTxYmd`, and paid schedule `effTxDate`, falling back to `buildMarkAllFiscalMonthsDirtyStmt` when existing member savings or migration loans are overwritten, appending 1 statement before `executeChunkedBatch`.
- `functions/api/audit-orphan/sync.ts` — Added `markAllFiscalMonthsDirtySafe` after `delete_orphans`, `cleanup_saldo_awal`, and `cleanup_topup` deletions (`deletedCount > 0`) without altering `deletedCount` batch change sums; tracked `minDueDate` via `pickEarliestDate(minDueDate, dueDateYmd, dbSch?.due_date)` in `sync_installments` and appended 1 `buildMarkFiscalMonthDirtyStmt` before `executeChunkedBatch` (with `markAllFiscalMonthsDirtySafe` fallback when only legacy cleanup deleted rows).

## Verification
- `npm run typecheck:functions`: ⚠️ Exited 1 in isolated worktree (`TS2688: Cannot find type definition file for '@cloudflare/workers-types'`).
- `./node_modules/.bin/tsc -p functions/tsconfig.json --noEmit --types C:/SISKOP/node_modules/@cloudflare/workers-types`: ✅ Exited 0 (0 errors; `--listFiles` confirmed all 7 modified files were checked).
- `./node_modules/.bin/tsc -p functions/tsconfig.json --noEmit --noUnusedLocals --types C:/SISKOP/node_modules/@cloudflare/workers-types` filtered to modified files: ✅ 0 errors/warnings in any of the 7 modified files.
- `./node_modules/.bin/vitest run functions/lib/fiscalMonthlySummary.test.ts`: ✅ Passed (`1 passed (1)`, `8 passed (8)`).
- `Select-String` for `INSERT OR REPLACE` across all 7 modified files: ✅ 0 matches.

## Deferred
None.
