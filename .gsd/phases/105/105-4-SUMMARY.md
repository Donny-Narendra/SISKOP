---
phase: 105
plan: 4
completed_at: 2026-12-06T17:33:00+07:00
duration_minutes: 9
---

# Summary: Plan 105.4 — Lebaran Disbursement Cycles D1 API, Bulk Withdrawal Service & Lebaran UI

## Results
- 3/3 tasks completed atomically with per-task commits
- All TypeScript checks (`functions/tsconfig.json` and `npm run typecheck`) and all 3 paired Vitest suites passed (26/26 tests) with zero remaining `supabase` references across all 9 plan-scoped files

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Create D1 endpoints for lebaran cycles, execution, and replay | `6a9d20c1` | ✅ |
| 2 | Migrate `bulkWithdrawalService.ts`, `BulkLebaranTab.tsx`, and `penarikan-simpanan/index.tsx` | `9d35ab66` | ✅ |
| 3 | Update unit tests for `bulkWithdrawalService`, `BulkLebaranTab`, and `penarikan-simpanan` | `d0639acc` | ✅ |

## Deviations Applied
- `[Rule 3 - Blocking]` Ran `npm ci --prefer-offline` in the worktree because `node_modules/@cloudflare/workers-types` was absent in the isolated worktree environment, blocking `npx tsc -p functions/tsconfig.json --noEmit` (`package.json` and `package-lock.json` remained untouched, and tracked `node_modules` changes were excluded from all task commits).

## Files Changed
- `functions/api/deposits/lebaran-cycles.ts` — D1 endpoint implementing `GET` (`list`, `last_completed`, `recipients`, `simulation` with cut-off eligibility, active loan aggregation, and deposit breakdown segments), `POST` (`create_draft`, `add_historical` single/batch with HTTP 409 duplicate rejection, `record_manual`), `PUT`/`PATCH` (reject draft to `REJECTED` with notes), and `DELETE` (cascade delete `lebaran_disbursement_items` + `lebaran_disbursement_cycles`) with `writeAuditLog`.
- `functions/api/deposits/lebaran-cycles/execute.ts` — Admin-only `POST` endpoint executing 100% cut-off-eligible Lebaran disbursement atomically via `executeChunkedBatch`: inserts `KW-THR-[YEAR]-[NRP]` `withdrawal` transactions, recalculates `member_deposits.balance`, inserts `lebaran_disbursement_items`, records 1 aggregate `cash_flow` (`out`, `PENARIKAN_SIMPANAN`) entry, marks cycle `COMPLETED`, and logs via `writeAuditLog`.
- `functions/api/deposits/lebaran-cycles/replay.ts` — Admin-only `POST` porting `replay_lebaran_disbursement_cycles` to D1: clears prior `KW-THR-%` / Lebaran disbursement withdrawals and `lebaran_disbursement_items`, replays all cycles chronologically ASC (respecting `joined_at <= disbursement_date`), updates cycle totals, resynchronizes `member_deposits.balance`, and returns `{ success: true, totalCycles, totalRecipients, totalAmount, mode: 'rpc' }`.
- `src/services/bulkWithdrawalService.ts` — Replaced `supabaseClient` and client-side PostgREST fallbacks with `apiFetch` calls to `/api/deposits/lebaran-cycles*`, preserving all pure cut-off/breakdown helper functions and `bulkWithdrawalService` exports.
- `src/pages/admin/penarikan-simpanan/BulkLebaranTab.tsx` — Removed `supabaseClient` import and switched approver lookup to `useAuth()` at component top level.
- `src/pages/admin/penarikan-simpanan/index.tsx` — Removed `supabaseClient` import, used `useAuth()` for `user?.id`, and updated `generateNextCompactRegister` call to the D1 signature without `supabase`.
- `src/services/bulkWithdrawalService.test.ts` — Removed `supabaseClient` mock, added `apiFetch` mock preserving `ApiError` and pure helper coverage (24/24 tests).
- `src/pages/admin/penarikan-simpanan/BulkLebaranTab.test.tsx` — Replaced `supabaseClient` mock with `AuthContext` (`useAuth`) and `apiClient` mocks (1/1 test).
- `src/pages/admin/penarikan-simpanan/index.test.tsx` — Replaced `supabaseClient` mock with `AuthContext` (`useAuth`) and `apiClient` mocks (1/1 test).

## Verification
- `npx tsc -p functions/tsconfig.json --noEmit`: ✅ Passed (exit code 0)
- `npm run typecheck`: ✅ Passed (exit code 0)
- `npx vitest run src/services/bulkWithdrawalService.test.ts src/pages/admin/penarikan-simpanan/BulkLebaranTab.test.tsx src/pages/admin/penarikan-simpanan/index.test.tsx`: ✅ Passed (3 files, 26/26 tests)
- `Select-String` across all 9 plan-scoped files for `supabase`: ✅ Passed (0 matches)

## Deferred
- Sibling test files `src/pages/admin/penarikan-simpanan/LebaranDatesTab.test.tsx` and `src/pages/admin/penarikan-simpanan/CycleRecipientsModal.test.tsx` still contain stale `vi.mock('../../../lib/supabaseClient')` declarations outside this plan's scope and are scheduled for cleanup in Wave 5 (`105-16`..`105-19`).
