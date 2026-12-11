---
phase: 110
plan: 3
completed_at: 2026-12-11T06:46:00Z
---

# Summary: Plan 110.3 — Wire Dirty-Flag into POS/Retail, Cash Flow, Store Credit & Failed Debit Endpoints

## Results
- 2 tasks completed across all 8 endpoint files scoped in `110-3-PLAN.md`
- 0 files modified outside plan scope
- All verification checks passed (see Verification section for worktree `--typeRoots` note)

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Wire dirty-flag invalidation into POS, Retail Sales Import, and Cash Flow endpoints | `e09fc1f4` | ✅ |
| 2 | Wire dirty-flag invalidation into Store Credit and Failed Debit endpoints | `e984721a` | ✅ |

## Deviations Applied
None in implementation logic — executed as planned across the 8 files in `110-3-PLAN.md`.

**Environment Note on Verification:**
- Running `npm run typecheck:functions` directly inside the isolated git worktree failed with `TS2688: Cannot find type definition file for '@cloudflare/workers-types'` because the worktree's partial `node_modules` directory omitted `node_modules/@cloudflare`.
- Verified the full `functions/tsconfig.json` program cleanly (exit code `0`, 0 errors, `--listFiles` confirmed all 8 modified files included) using `npx tsc -p functions/tsconfig.json --noEmit --typeRoots "C:/SISKOP/node_modules/@types,C:/SISKOP/node_modules"` without modifying `functions/tsconfig.json` or `node_modules`.
- Running `npm test` (`vitest run`) modified three tracked PDF fixtures in the working copy (`Lampiran-Kewajiban-Anggota-2026-06.pdf`, `Lampiran-Simpanan-Anggota-2026-06.pdf`, `Laporan-Keuangan-SIMKOP-2026-12-31.pdf`); all three were immediately restored via `git checkout --` prior to committing Task 2.

## Files Changed
- `functions/api/pos/checkout.ts` — Appended `buildMarkFiscalMonthDirtyStmt(env.DB, txDate, nowIso)` at the end of `buildBatchStatements` so checkout batches atomically mark affected months dirty without shifting result indices.
- `functions/api/reports/retail/import-sales.ts` — Tracked `minSaleDate` across all `newInvoices` via `pickEarliestDate` and appended a single `buildMarkFiscalMonthDirtyStmt(env.DB, minSaleDate, nowIso)` to `writeStmts` before `executeChunkedBatch`.
- `functions/api/cash-flow/index.ts` — Added `markFiscalMonthDirtySafe` for manual `create`, earliest-date tracking (`recoveryDate`, deleted/updated `SALDO_AWAL_SIMPANAN` dates, `openingTxDate`) with `buildMarkFiscalMonthDirtyStmt` / `markFiscalMonthDirtySafe` in `sync_opening_savings`, and `DELETE FROM fiscal_monthly_summaries` inside the `reset_financial_transactions` `env.DB.batch`.
- `functions/api/cash-flow/[id].ts` — Extracted `existingEffDate` via `extractValidYmd(existing.transaction_date) || extractValidYmd(existing.created_at)` and called `markFiscalMonthDirtySafe` with `pickEarliestDate(existingEffDate, nextTransactionDate)` in `handleUpdate` (`PUT`/`PATCH`) and `existingEffDate` in `onRequestDelete`.
- `functions/api/cash-flow/audit.ts` — Tracked earliest affected dates in `handleSyncMatrixDeposits` (preserving `syncedCount`), `handleSyncFailedDebits` (across updates, deletes, and inserts without altering `syncedCount`), and `handleApplyCashFlowRepairs` (chunked `IN (...)` lookup of existing `transaction_date`/`created_at` before updates/deletes combined with new dates, appended once to the final batch); left `enrich_member_deposit_descriptions` untouched.
- `functions/api/store-credit/payments.ts` — Appended `buildMarkFiscalMonthDirtyStmt(env.DB, effectiveTxDate, nowIso)` once per batch across `pay_schedule`, `settle` / `settle_full`, and `batch_salary_import` (when `statements.length > 0`).
- `functions/api/failed-debits/index.ts` — Wired `buildMarkAllFiscalMonthsDirtyStmt` (when `batch_import` overwrite clears existing member records, and inside `onRequestDelete` batch) and `buildMarkFiscalMonthDirtyStmt` (earliest `disbursementPeriod`/`paymentPeriod` date in `batch_import` append mode, and `effectivePeriod.transactionDate` in Mode B create/topup).
- `functions/api/failed-debits/payments.ts` — Computed `minTxDate` across `normalizedAllocations` via `pickEarliestDate` and appended `buildMarkFiscalMonthDirtyStmt(env.DB, minTxDate, nowIso)` before `env.DB.batch` / `executeChunkedBatch`.

## Verification
- `npx tsc -p functions/tsconfig.json --noEmit --typeRoots "C:/SISKOP/node_modules/@types,C:/SISKOP/node_modules"` — ✅ Passed (exit code `0`, 0 errors; `--listFiles` verified all 8 modified files)
- `npm run typecheck:functions` — ⚠️ Failed in isolated worktree (`TS2688` due to missing `node_modules/@cloudflare/workers-types` in worktree copy)
- `npm test` (`vitest run`) — ✅ Passed (`137 passed (137)`, `1961 passed (1961)` tests)
- `Select-String -Path 'functions/**/*.ts' -Pattern 'INSERT\s+OR\s+REPLACE'` — ✅ Zero `INSERT OR REPLACE` statements in `functions/` (only negative test assertions in `functions/lib/fiscalMonthlySummary.test.ts`)
