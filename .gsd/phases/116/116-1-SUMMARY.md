---
phase: 116
plan: 1
completed_at: 2026-12-14T01:01:00+07:00
duration_minutes: 7
---

# Summary: Plan 116.1 — Engine 2 Pure Extensions, D1 Helper, & Deposit Metadata/Read Endpoints

## Results
- 2/2 tasks completed and committed atomically
- All TypeScript checks (`functions/tsconfig.json` and root `tsconfig.json`), targeted Vitest suites (`15/15` tests), production build (`npm run build`), and zero-`audit_logs` static audits passed

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Extend `depositSummaryEngine.ts` and create shared D1 Engine 2 helper `functions/lib/depositEngineD1.ts` | `a9943137` | ✅ |
| 2 | Add `usage_mode` & zero-audit compliance to `deposit_types` endpoints and expose Engine 2 columns on `GET /api/deposits` | `ccc73f75` | ✅ |

## Deviations Applied
None — executed as planned.

## Files Changed
- `src/shared/engines/depositSummaryEngine.ts` — Preserved all existing exports and added `VALID_DEPOSIT_USAGE_MODES`, `isValidDepositUsageMode`, `inferDepositUsageMode`, `parseDepositSummaryJson`, `parseDepositYearlySummaryJson`, and `applyDepositWithdrawal` (guarding `ACTIVE` status and rejecting `TIDAK_DITARIK` & `KHUSUS_BELANJA_POS`).
- `functions/lib/depositEngineD1.ts` — Created shared D1 persistence helper for Engine 2 exporting `hydrateDepositEngineState`, `buildUpdateMemberDepositEngineStmt` (dirty-checked `WHERE`), `buildBumpMemberDepositsSyncStmt`, `prepareUpsertConsolidatedCashFlowStmt`, `upsertConsolidatedCashFlow`, `prepareDecrementOrDeleteConsolidatedCashFlowStmt`, `decrementOrDeleteConsolidatedCashFlow`, and `buildWithdrawalBlockedMessage` with 0 `audit_logs` or `deposit_transactions` writes.
- `functions/api/deposits/types.ts` — Removed `writeAuditLog` import/calls (0 `audit_logs` queries/writes), added `usage_mode` read/validation/persistence (`TIDAK_DITARIK` -> `can_be_withdrawn = 0`, `PENCAIRAN_MASSAL` -> `1`, `KHUSUS_BELANJA_POS` -> preserved/`0`), and updated `DELETE` guard to check both read-only `deposit_transactions` and `member_deposits (balance != 0 OR COALESCE(monthly_summary_json, '{}') != '{}')`.
- `functions/api/deposit-types/bulk-import.ts` — Added optional `usage_mode` validation and inference via `inferDepositUsageMode`, synced `can_be_withdrawn`, and included `usage_mode` in `ON CONFLICT(code) DO UPDATE SET ... WHERE ...` dirty-check clause with 0 `audit_logs` writes.
- `functions/api/deposits/index.ts` — Added `dt.usage_mode`, `md.deposit_type_code`, `md.total_in_all_time`, `md.total_out_all_time`, `md.last_paid_period`, `md.custom_monthly_rate`, `md.status`, `md.monthly_summary_json`, `md.yearly_summary_json`, and parsed `monthly_summary`/`yearly_summary` to `GET /api/deposits`, added `?scope=active` filter & `?realtime=1` (`Cache-Control: no-store`), exposed `usage_mode` on `types`, and preserved read-only `deposit_transactions` archive behavior.

## Verification
- `npx tsc -p functions/tsconfig.json --noEmit`: ✅ Passed (exit 0)
- `npx tsc --noEmit`: ✅ Passed (exit 0)
- `npx vitest run src/shared/engines/depositSummaryEngine.test.ts functions/api/sync/mutationHooks.test.ts`: ✅ Passed (`2 test files, 15 tests passed`)
- `npm run build`: ✅ Passed (`vite build` exit 0)
- Static audit (`Select-String` for `writeAuditLog|audit_logs|INSERT OR REPLACE|DROP TABLE`): ✅ 0 matches across all 5 modified files; `deposit_transactions` appears strictly in read-only `SELECT` queries (`types.ts` DELETE guard and `index.ts` archive view).

## Deferred
- Additional dedicated unit tests for the new functions in `depositSummaryEngine.ts` (`applyDepositWithdrawal`, `inferDepositUsageMode`, JSON parsers) and `depositEngineD1.ts` / `GET /api/deposits` are scheduled in the later Wave test-expansion plan (`116-10-PLAN.md`) and were not added out-of-scope in this plan.
