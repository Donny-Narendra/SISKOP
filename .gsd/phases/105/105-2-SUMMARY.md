---
phase: 105
plan: 2
completed_at: 2026-12-06T17:23:00+07:00
duration_minutes: 7
---

# Summary: Plan 105.2 — System Reset, Loan Revert-Pending Endpoints & Service/UI Migration

## Results
- 3/3 tasks completed atomically with per-task commits
- All TypeScript checks and unit tests passed with zero remaining `supabaseClient` / `VITE_SUPABASE_*` references in plan-scoped files

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Create `/api/system/reset` and `/api/loans/revert-pending` D1 endpoints | `0adc93f3` | ✅ |
| 2 | Migrate `systemResetService.ts`, `ApprovalPinjaman.tsx`, and `savingsWithdrawalService.ts` | `c9075df4` | ✅ |
| 3 | Update `systemResetService.test.ts` and `savingsWithdrawalService.test.ts` | `59f66404` | ✅ |

## Deviations Applied
- `[Rule 3 - Blocking]` Installed `@cloudflare/workers-types@5.20261203.1` (`npm install --no-save --prefer-offline --no-audit --no-fund --ignore-scripts`) into the worktree's gitignored `node_modules/` because the isolated git worktree lacked `@cloudflare/workers-types`, blocking `npx tsc -p functions/tsconfig.json --noEmit` (`package.json` and `package-lock.json` remained unmodified).
- In `functions/api/system/reset.ts`, queried `sqlite_master` before assembling the atomic `env.DB.batch()` statements so tables introduced by parallel Plan `105.1` (`system_settings`, `lebaran_disbursement_cycles`, `lebaran_disbursement_items`) are safely included when present and skipped gracefully prior to `0006` migration merge, and cleared `loans.refinanced_loan_id = NULL` before deleting `loans` to avoid self-referential FK issues.
- In `functions/api/loans/revert-pending.ts`, reset `sisa_pinjaman = COALESCE(NULLIF(principal_amount, 0), amount, 0)` and `start_date = NULL` alongside `status = 'pending'`, `approved_by = NULL`, `approved_at = NULL`, `disbursed_at = NULL`, using subqueries inside a single 4-statement `env.DB.batch()` to avoid D1 bound-parameter limits on large loan sets.

## Files Changed
- `functions/api/system/reset.ts` — Admin-only `GET` (11 transactional table counts with per-table try/catch) and `POST` (`reset_transactional` with `'RESET DATA TRANSAKSI'` & member status restoration to `'aktif'`/`'ACTIVE'`; `reset_all_members` with `'RESET ANGGOTA'` & member/cash_flow cleanup + `writeAuditLog`).
- `functions/api/loans/revert-pending.ts` — Admin-only `POST` validating `'RESET PINJAMAN'`, atomically deleting linked `cash_flow`, `loan_repayments`, and `loan_schedules`, resetting non-pending/draft/rejected `loans` back to `'pending'`, and logging via `writeAuditLog`.
- `src/services/systemResetService.ts` — Replaced `supabaseClient` RPC/table queries with `apiFetch` calls to `/api/system/reset` (`GET` preview with 0-fallback on error, `POST` transactional reset + `clearTransactionalLocalCaches()`), and updated `PRESERVED_MASTER_TABLES` names (`koperasi_profile` → `cooperative_settings`, `pengelola` → `users`).
- `src/pages/admin/ApprovalPinjaman.tsx` — Removed `supabaseClient` import and `VITE_SUPABASE_URL` / RPC check in `handleResetActiveLoansToPending`, replacing with `apiFetch` `POST /api/loans/revert-pending`.
- `src/services/savingsWithdrawalService.ts` — Removed unused `import { supabase } from '../lib/supabaseClient'`.
- `src/services/systemResetService.test.ts` — Replaced `supabaseClient` mocks with `apiFetch` mocks verifying D1 master table names, confirmation phrase guard, `POST /api/system/reset` + cache clearing, error propagation, `GET /api/system/reset` aggregation, and failure fallback (7/7 tests).
- `src/services/savingsWithdrawalService.test.ts` — Replaced `supabaseClient` mocks with `apiFetch` mocks verifying `GET /api/deposits?view=accounts`, `POST /api/deposits/transactions` (`transaction_type: 'withdrawal'`), description formatting, and insufficient balance error propagation (5/5 tests).

## Verification
- `npx tsc -p functions/tsconfig.json --noEmit`: ✅ Passed (exit code 0)
- `npm run typecheck` (`tsc --noEmit`): ✅ Passed (exit code 0)
- `npx vitest run src/services/systemResetService.test.ts src/services/savingsWithdrawalService.test.ts`: ✅ Passed (2 files, 12/12 tests)
- `npx vitest run src/services/systemResetService.test.ts src/services/savingsWithdrawalService.test.ts src/pages/admin/PengaturanKoperasi.test.tsx src/pages/admin/ApprovalPinjaman.test.tsx`: ✅ Passed (4 files, 66/66 tests)
- `Select-String` across all 7 scoped files for `supabase|VITE_SUPABASE|PGRST`: ✅ Passed (0 matches)

## Deferred
- `src/services/memberService.ts` (`resetAllMembersData`) still calls `supabase.rpc('reset_all_members_data', ...)` and is scheduled for migration to `POST /api/system/reset` (`action: 'reset_all_members'`) in Wave 3 (`105-7`/`105-8`).
