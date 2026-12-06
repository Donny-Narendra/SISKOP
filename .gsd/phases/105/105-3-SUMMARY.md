---
phase: 105
plan: 3
completed_at: 2026-12-06T17:33:00Z
duration_minutes: 12
---

# Summary: Plan 105.3 — Savings Rate Tiers D1 API & Rates/Billing/Deposit Services Migration

## Results
- 3/3 tasks completed
- All verifications passed (`tsc -p functions/tsconfig.json --noEmit`, `npm run typecheck`, `vitest run` on all 3 paired test suites + 3 UI regression suites)
- Zero `supabase` / `supabaseClient` references remaining across all 7 target files

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Create `/api/deposits/rates` endpoint for rate tiers and member lebaran rates | `7937379e` | ✅ |
| 2 | Migrate `savingsRateService.ts`, `depositManagementService.ts`, and `savingsBillingService.ts` | `12c24ade` | ✅ |
| 3 | Update paired unit test files for rates, billing, and deposits (incl. Rule 1 fix in `savingsBillingService.ts`) | `8b618681` | ✅ |

## Deviations Applied
- `[Rule 1 - Bug]` In `src/services/savingsBillingService.ts`, updated `paySavingsBillArrears` to format `description` via `formatMatrixDepositCashFlowDescription` (included in `8b618681`) so that server-side `cash_flow` rows created by `POST /api/deposits/transactions` retain member NRP, member name, period, and receipt reference number parity.
- `[Rule 3 - Blocking]` Ran `npm ci --prefer-offline` inside the isolated worktree (left unstaged in `node_modules/`) because `@cloudflare/workers-types` and `wrangler` were missing from the worktree's initial `node_modules`, blocking `npx tsc -p functions/tsconfig.json --noEmit`.

## Deferred
- **Out-of-scope observation in `functions/api/deposits/transactions.ts` (owned by Plan 105.6):** Lines 363–404 track `createdAccounts` as a `Set<string>` rather than a `Map<string, string>`. When a single `POST /api/deposits/transactions` batch contains 2+ `items` for the same `(member_id, deposit_type_id)` pair whose `member_deposits` account does not yet exist in D1, item 2 generates a second `newAccountId` without emitting `INSERT OR IGNORE` for it. Deferring to Plan 105.6 (which already modifies `functions/api/deposits/transactions.ts`) avoids Wave 2 merge conflicts.
- `src/services/savingsRateParity.test.ts` still contains `supabaseClient` mocks (scheduled in Wave 5 / test-cleanup wave).

## Files Changed
- `functions/api/deposits/rates.ts` — Created D1 Pages Function handling `GET` (`scope=tiers|member_lebaran|all`, `deposit_type_code`, `member_id`), `POST`, `PUT`, `PATCH`, and `DELETE` (`requireAdmin`, `toIntRupiah`, `writeAuditLog`) for `savings_rate_tiers` and `member_lebaran_rates`.
- `src/services/savingsRateService.ts` — Migrated `getRateTiers`, `addRateTier`, added `updateRateTier`, migrated `deleteRateTier`, `fetchAllMemberLebaranRatesPaged`, `fetchAllActiveMembersPaged`, `getMemberLebaranRates`, `upsertMemberLebaranRate`, `deleteMemberLebaranRate`, `loadSavingsRateConfig`, `getActivePokokTariff`, and `bulkUpsertMemberLebaranRatesChunked` to `/api/deposits/rates`, `/api/deposits/types`, `/api/members?status=ACTIVE`, and `POST /api/members/batch` (`action: 'update_lebaran_rate'`).
- `src/services/depositManagementService.ts` — Removed `supabaseClient` and `monthly_deposit_commitments` query; refactored `getMonthlyDepositCommitments` to compute monthly commitments in memory from `/api/members?status=ACTIVE`, `/api/deposits?view=all`, and `loadSavingsRateConfig`.
- `src/services/savingsBillingService.ts` — Removed `supabaseClient`, `fetchAllPaged`, and `resolveCutoffDateInfo`; switched cut-off reading to `/api/system-settings?key=initial_savings_effective_date` + `parseCutoffDateInfo`; switched data loading to `/api/members?status=ACTIVE` and `/api/deposits?view=all`; switched `paySavingsBillArrears` to `generateNextCompactRegister` (`KS`) and atomic batch `POST /api/deposits/transactions`.
- `src/services/savingsRateService.test.ts` — Replaced `supabaseClient` mock with `apiFetch` mock routing and `bulkWithdrawalService` cycle mock (32 tests).
- `src/services/depositManagementService.test.ts` — Replaced `supabaseClient` mock with `apiFetch` mock routing across CRUD, member bills, transactions, and monthly commitments (9 tests).
- `src/services/savingsBillingService.test.ts` — Replaced `supabaseClient` mock with `apiFetch` in-memory D1 router covering `/api/members`, `/api/deposits`, `/api/deposits/rates`, `/api/system-settings`, `/api/registers/next`, and `POST /api/deposits/transactions` (14 tests).

## Verification
- `npx tsc -p functions/tsconfig.json --noEmit` (post-Task 3 final commit): ✅ Passed (exit code 0)
- `npm run typecheck` (post-Task 3 final commit): ✅ Passed (`tsc --noEmit`, exit code 0)
- `npx vitest run src/services/savingsRateService.test.ts src/services/depositManagementService.test.ts src/services/savingsBillingService.test.ts` (post-Task 3 final commit): ✅ Passed (`3` test files, `55` tests passed)
- `npx vitest run src/pages/admin/PengaturanKoperasi.test.tsx src/pages/admin/DashboardSimpanan.test.tsx src/components/members/MemberLebaranRateModal.test.tsx`: ✅ Passed (`3` test files, `44` tests passed)
- `Select-String` scan for `supabase` across all 6 migrated `src/services/*` files: ✅ Passed (0 matches)
