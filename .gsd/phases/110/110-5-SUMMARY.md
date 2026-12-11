---
phase: 110
plan: 5
completed_at: 2026-12-11T06:46:00Z
duration_minutes: 6
---

# Summary: Plan 110.5 — Wire Dirty-Flag into Loan Lifecycle & Settlement Endpoints

## Results
- 2 tasks completed atomically with per-task commits across all 6 loan and settlement mutation endpoints
- Functions TypeScript typecheck (`--typeRoots "C:/SISKOP/node_modules"`), root typecheck, full Vitest suite (`137 passed (137)`, `1961 passed (1961)`), and `INSERT OR REPLACE` static audit passed after final edits

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Wire dirty-flag invalidation into Loan Edit, Loan Approve, and Loan Repayments | `be4f2138` | ✅ |
| 2 | Wire dirty-flag invalidation into Loan Revert, Loan Import, and Instant Settlement endpoints | `8ddb14f7` | ✅ |

## Deviations Applied
- **[Rule 3 - Environment Worktree Verification]** `npm run typecheck:functions` failed in this isolated worktree with `error TS2688: Cannot find type definition file for '@cloudflare/workers-types'` because the worktree `node_modules/` omitted `@cloudflare/`. Verified functions compilation via `npx tsc -p functions/tsconfig.json --noEmit --typeRoots "C:/SISKOP/node_modules"` (0 errors, confirmed all edited files checked via `--listFiles`).

## Files Changed
- `functions/api/loans/[id].ts` — Added `markFiscalMonthDirtySafe` and `pickEarliestDate`: in `onRequestDelete`, resolves `oldEffDate` from `transaction_date`, `disbursed_at`, `start_date`, `created_at` and marks dirty when deleted loan was not strictly unapproved/zero-impact (`deletedCfChanges > 0`, `deletedSchedChanges > 0`, `repayCount > 0`, disbursed/approved timestamps, or counted status); in `handleUpdateLoan` (`PUT`/`PATCH`), computes `pickEarliestDate(oldEffDate, newEffDate)` and marks dirty after update when a counted loan or status transition modifies `status`, `sisa_pinjaman`, dates, or `notes`.
- `functions/api/loans/[id]/approve.ts` — Appended single `buildMarkFiscalMonthDirtyStmt(context.env.DB, effectiveDate, nowIso)` statement at the end of `statements` before `executeChunkedBatch` (covering both loan disbursement and top-up settlement rows).
- `functions/api/loans/repayments.ts` — Wired dirty-flag invalidation into all 4 actions:
  - `cancel_payment`: queries `payment_method`, `period_year`, `period_month`, `transaction_date`, `payment_date`, `created_at` BEFORE deletion, resolves earliest effective date via `pickEarliestDate` + `resolveRepaymentEffectiveYmd` (falling back to `schedule.due_date` / `getTodayJakartaIso()`), and appends `buildMarkFiscalMonthDirtyStmt` to the cancellation batch.
  - `matrix_bulk_settle`: tracks earliest `txDate` via `pickEarliestDate` across settled schedules and appends 1 `buildMarkFiscalMonthDirtyStmt` before `executeChunkedBatch`.
  - `bulk_settle`: tracks earliest date across `effectiveDate` and `resolveRepaymentEffectiveYmd` and appends 1 `buildMarkFiscalMonthDirtyStmt` before `executeChunkedBatch`.
  - `pay` (single schedule & FIFO): resolves earliest date across `txDate`, `resolveRepaymentEffectiveYmd`, and schedule period date via `pickEarliestDate` and appends 1 `buildMarkFiscalMonthDirtyStmt` before `executeChunkedBatch`.
- `functions/api/loans/revert-pending.ts` — Appended `buildMarkAllFiscalMonthsDirtyStmt(context.env.DB, nowIso)` at the end of `context.env.DB.batch([...])` (preserving `batchResults[0..3]` change counts).
- `functions/api/loans/import.ts` — Extended initial-loan overwrite lookup with `transaction_date, disbursed_at, start_date, created_at`, tracked `minDate = pickEarliestDate(...)` across overwritten initial loans, `disbursedDateStr`, and `effectiveTxDate`, and appended 1 `buildMarkAllFiscalMonthsDirtyStmt` (for `replace`/`full` mode) or `buildMarkFiscalMonthDirtyStmt(context.env.DB, minDate, nowIso)` before `executeChunkedBatch`.
- `functions/api/settlements/process.ts` — Appended `buildMarkFiscalMonthDirtyStmt(env.DB, todayJakarta, nowIso)` into Mode 2 (`instant_payoff` / `surplus_payout`) `statements` before `env.DB.batch` / `executeChunkedBatch` (preserving `batchResults[0]` anggota update check; `debtor_transition` left un-dirtied as it creates no loan/cash-flow financial impact).

## Verification
- `npm run typecheck:functions`: ⚠️ Worktree `node_modules` lacks `@cloudflare/workers-types` (`TS2688`).
- `npx tsc -p functions/tsconfig.json --noEmit --typeRoots "C:/SISKOP/node_modules"`: ✅ Exited 0 (0 errors; `--listFiles` confirmed all 6 edited files checked).
- `npm run typecheck`: ✅ Exited 0.
- `npx vitest run`: ✅ Passed (`137 passed (137)`, `1961 passed (1961)`), including `functions/lib/fiscalMonthlySummary.test.ts` (`8 passed (8)`).
- `Get-ChildItem -Path functions -Recurse -File | Select-String -Pattern "INSERT OR REPLACE"`: ✅ 0 implementation matches (only existing negative test assertions in `functions/lib/fiscalMonthlySummary.test.ts`).

## Deferred
None.
