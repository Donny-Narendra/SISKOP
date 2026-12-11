---
phase: 110
plan: 6
completed_at: 2026-12-11T06:44:32.039Z
---

# Summary: Plan 110.6 — Wire Dirty-Flag into Inventory, Purchase Returns, Opname, Closings, POS Settings & System Reset

## Results
- 2 tasks completed across 9 backend endpoint files
- All verifications passed (`npm run typecheck:functions`, `npm run typecheck`, `npm test`, `npm run build`, static `INSERT OR REPLACE` audit)

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Wire dirty-flag invalidation into Purchases/Stock Movements, Purchase Returns, and Stock Opname | `57502f9f` | ✅ |
| 2 | Wire dirty-flag invalidation into Monthly Closing, Year-End Closing, POS Settings & System Reset | `3137271c` | ✅ |

## Deviations Applied
- `[Rule 3 - Blocking]` Worktree `node_modules` was missing `@cloudflare/workers-types` (causing `npm run typecheck:functions` to fail initially with `error TS2688`). Restored the missing devDependencies from the local npm offline cache via `npm install --offline --no-save @cloudflare/workers-types@^5.20261203.1` with zero changes to `package.json` or `package-lock.json`.

## Files Changed
- `functions/api/products/stock-movements.ts` — Appended `buildMarkFiscalMonthDirtyStmt(env.DB, txDate, nowIso)` to Case 1 (`executeChunkedBatch`) and Case 2 (`env.DB.batch`).
- `functions/api/purchase-returns/index.ts` — Resolved `effectiveReturnDate` via `extractValidYmd(returnDateRaw) || getTodayJakartaIso()` and appended `buildMarkFiscalMonthDirtyStmt(env.DB, effectiveReturnDate, nowIso)` inside `buildAtomicBatchStatements`.
- `functions/api/purchase-returns/[id].ts` — Called `markFiscalMonthDirtySafe(env.DB, pickEarliestDate(existing.return_date, nextReturnDate), nowIso)` after updating the return record in `onRequestPut` / `onRequestPatch`.
- `functions/api/purchase-returns/[id]/complete.ts` — Appended `buildMarkFiscalMonthDirtyStmt(env.DB, txDate, nowIso)` into the completion `env.DB.batch(statements)`.
- `functions/api/stock-opname/tasks.ts` — Appended `buildMarkFiscalMonthDirtyStmt(env.DB, pickEarliestDate(nowIso.slice(0, 10), getTodayJakartaIso()), nowIso)` inside `resolve_task` when `appliedDelta !== 0` before `executeChunkedBatch`.
- `functions/api/monthly-closing/save.ts` — Called `markFiscalMonthDirtySafe(env.DB, \`\${fiscalYear}-\${String(periodMonth).padStart(2, '0')}-01\`)` after saving and cascading monthly closings.
- `functions/api/year-end/index.ts` — Called `markFiscalMonthDirtySafe(db, pickEarliestDate(preview.closingDate, \`\${fiscalYear}-12-31\`), nowIso)` in `executeYearEndClosingD1` (`close` action) and appended `buildMarkFiscalMonthDirtyStmt(env.DB, effectiveDate, nowIso)` into `stmts` before `env.DB.batch(stmts)` in `prior_adjustment`. Verified no delete/reopen handler exists in `functions/api/year-end/index.ts`.
- `functions/api/pos/settings.ts` — Appended `buildMarkAllFiscalMonthsDirtyStmt(context.env.DB, nowIso)` (when `fiscal_monthly_summaries` exists) into the `reset_history` `env.DB.batch(statements)`.
- `functions/api/system/reset.ts` — Added `'fiscal_monthly_summaries'` to both `TRANSACTIONAL_TABLES_DELETE_ORDER` and `ALL_MEMBERS_TABLES_DELETE_ORDER`.

## Verification
- `npm run typecheck:functions`: ✅ Passed (`tsc -p functions/tsconfig.json --noEmit`, exit code 0)
- `npm run typecheck`: ✅ Passed (`tsc --noEmit`, exit code 0)
- `npm test`: ✅ Passed (`137 passed (137)` test files, `1961 passed (1961)` tests)
- `npm run build`: ✅ Passed (`vite build`, `2310 modules transformed`, built in `1.48s`; generated PDF/dist side effects restored so only plan files remain in commits)
- `git grep -n -i "INSERT OR REPLACE" functions/`: ✅ Passed (0 SQL `INSERT OR REPLACE` statements; only negative test assertions in `functions/lib/fiscalMonthlySummary.test.ts`)

## Deferred
- None.
