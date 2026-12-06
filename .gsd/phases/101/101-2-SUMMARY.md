---
phase: 101
plan: 2
completed_at: 2026-12-06T04:40:00Z
---

# Summary: Plan 101.2 — Migrasi Service & Halaman Frontend Pinjaman ke `/api/loans/*` + Verifikasi Empiris End-to-End D1

## Results
- 2 tasks completed (`1` code migration commit + empirical production build, type-checks, unit tests, and 6-scenario E2E verification against `wrangler pages dev` + local D1)
- All static checks, UI unit tests (8 files / 204 tests), and all 6 empirical E2E scenarios passed with zero orphan data and balanced `cash_flow` entries

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Migrate Loan Services and Admin Loan/Setoran Pages from Supabase to `/api/loans/*` | `13326d84` | ✅ |
| 2 | Run Production Build, Type-Checks, and 6-Scenario Empirical E2E Verification on `wrangler pages dev` | _(no code changes required)_ | ✅ |

## Deviations Applied
- **[Rule 2 - Missing Guard]** Guarded `handleResetActiveLoansToPending` in `src/pages/admin/ApprovalPinjaman.tsx` so D1 deployments without `VITE_SUPABASE_URL` return a clear error instead of requesting `placeholder.supabase.co`.
- **[Task 2 - Verification-Only Outcome]** All static checks (`npx tsc -p functions/tsconfig.json --noEmit`, `npm run build`) and all 6 empirical E2E scenarios passed on the first run without requiring code edits to `functions/api/loans/*.ts`, `src/services/loanService.ts`, or `src/services/loanMatrixService.ts`. No commit was made for Task 2 because `--allow-empty` commits are forbidden.

## Files Changed
- `src/services/loanService.ts` — Removed `supabaseClient` dependency; preserved all exported types, pure helpers (`isRunningLoanStatus`, `isGoodsMarkupLoanType`, `isGoodsMarkupLoan`, `calculateGoodsMarkupScheduleSplit`, `rebalanceGoodsMarkupSchedulePortions`, `calculateRepaymentPortions`, `calculateTHPEligibility`, `calculateRemainingInstallmentDeficit`, `computeRealRemainingPrincipal`, `computeEarliestUnpaidScheduleInfo`), and public signatures (`applyLoan`, `createLoanApplication`, `approveLoan`, `approveLoanApplication`, `rejectLoan`, `paySchedule`, `makePayment`, `recordLoanRepayment`, `fullPayoff`, `getMemberTHP`, `getActiveLoanTypes`, `getActiveSameTypeLoanSummary`, `syncInitialLoanBalances`, `bulkSettleLoanInstallments`, `reconcileOverpaidSchedules`), plus added `getActiveLoansWithSchedulesByMember`, `getAllLoanTypes`, `createLoanProduct`, `updateLoanProduct`, `deleteLoanProduct`, `deleteLoan` routed via `apiFetch('/api/loans...')` and `apiFetch('/api/members/...')`.
- `src/services/loanMatrixService.ts` — Removed `supabaseClient` and `supabasePagination` dependencies; preserved all pure helpers, types, and exported functions; routed `getLoanMatrix`, `getLoanMatrixAvailableYears`, `getLoanInteractiveGrid`, `toggleLoanSchedulePaid`, `uncheckAllLoanSchedules`, `autoReconcileLoanInstallments`, `checkAllLoanUpToCurrentMonth`, `bulkCheckAllLoansUpToMonth`, `bulkCheckAllLoansUpToCurrentMonth`, `bulkAutoReconcileLoans`, `bulkAutoReconcileLoansUpToImportedBalance`, and `bulkAutoReconcileAllLoans` via `apiFetch('/api/loans/matrix')`, `apiFetch('/api/loans/:id')`, and `apiFetch('/api/loans/repayments')`.
- `src/services/salaryImportService.ts` — Replaced direct `loans` and `loan_schedules` queries in `exportPayrollBillingBySatkerExcel` with `apiFetch('/api/loans/matrix?year=...')` supporting `target_amount`, `monthly_target`, and `planned_installment_amount`.
- `src/pages/admin/PengajuanPinjaman.tsx` — Removed `supabase` and `fetchAllPaginatedSafe`; switched `loadAnggota()` to `getAnggota()` (`/api/members`) and `checkTHP()` active loan breakdown to `loanService.getActiveLoansWithSchedulesByMember(memberId)`.
- `src/pages/admin/ApprovalPinjaman.tsx` — Guarded `handleResetActiveLoansToPending` when `VITE_SUPABASE_URL` is absent.
- `src/pages/admin/DetailPinjaman.tsx` — Updated reload comment (`// Reload latest state from API`); verified zero direct Supabase calls.
- `src/pages/admin/SetoranPage.tsx` — Replaced `supabase.auth.getUser()` + `supabase.from('pengelola')` with `useOptionalAuth()` / `apiFetch('/api/auth/me')` for `cashierInfo`.

## Verification
- `Select-String -Path "src\services\loanService.ts","src\services\loanMatrixService.ts","src\services\salaryImportService.ts","src\pages\admin\PengajuanPinjaman.tsx","src\pages\admin\ApprovalPinjaman.tsx","src\pages\admin\DetailPinjaman.tsx","src\pages\admin\LoanMatrix.tsx","src\pages\admin\SetoranPage.tsx","src\pages\admin\TerimaSetoran.tsx" -Pattern "\.from\(['""](loans|loan_types|loan_products|loan_schedules|loan_installments|loan_repayments)['""]\)"`: ✅ Exit code 0 (0 matches).
- `npm run typecheck` (`tsc --noEmit`): ✅ Exit code 0.
- `npx tsc -p functions/tsconfig.json --noEmit`: ✅ Exit code 0.
- `npm run build` (`vite build`): ✅ Exit code 0 (`dist/index.html`, built in `1.44s`).
- UI & component unit tests (`npx vitest run src/pages/admin/PengajuanPinjaman.test.tsx src/pages/admin/ApprovalPinjaman.test.tsx src/pages/admin/DetailPinjaman.test.tsx src/pages/admin/LoanMatrix.test.tsx src/components/loans/LoanDetailModal.test.tsx src/components/loans/LoanScheduleModal.test.tsx src/pages/admin/SalaryImport.test.tsx src/components/setoran/SetoranReceiptModal.test.tsx`): ✅ 8 test files passed, 204 tests passed.
- 6-Scenario Empirical E2E against `npx wrangler pages dev dist --ip 127.0.0.1 --port 8788` + local D1 (`siskop-db`): ✅ All 6 scenarios + `/api/loans/matrix` & `/api/loans/:id` passed (exit code 0), temporary E2E data cleaned from local D1, and background `wrangler`/`workerd` processes stopped:
  1. `POST /api/loans/products` (`CASH_ZERO_INTEREST`) -> HTTP `201`.
  2. `POST /api/loans` (`2026-01-15`, `1200000`, tenor `6`) + `POST /api/loans/:id/approve` -> HTTP `201`/`200`; verified 6 `loan_schedules` (`2026-02-28`..`2026-07-31`, `@ 200000`, `margin_portion = 0`) and 1 `cash_flow` (`direction = 'out'`, `amount = 1200000`, `transaction_date = '2026-01-15'`).
  3. `POST /api/loans/repayments` (`action = 'bulk_settle'`, 2 first installments, `record_cash_flow = true`) -> HTTP `200`, `settledCount = 2`, `totalAmount = 400000`, `sisaPinjaman = 800000`; verified `loan_repayments` & `cash_flow` stamped `'2026-02-28'` and `'2026-03-31'`.
  4. `GET /api/loans/active-same-type` -> HTTP `200`, `remainingBalance = 800000`, `unpaidCount = 4`, `minAllowedDateIso = '2026-04-01'`.
  5. Negative top-up validation (`2026-03-15` < `2026-04-01`, and plafon `500000` < `800000`) -> both rejected with HTTP `400`.
  6. Valid top-up (`2026-04-10`, `2000000`, tenor `10`) + `POST /api/loans/:id/approve` -> HTTP `201`/`200`; verified old loan `status = 'paid'` & `sisa_pinjaman = 0`, 4 remaining installments settled with `payment_method = 'Kompensasi Top-Up'` on `'2026-04-10'`, `cash_flow` `in = 800000` & `out = 2000000` on `'2026-04-10'` (net out `1200000`), and 10 new schedules `2026-05-31`..`2027-02-28` (`@ 200000`).

## Deferred
- `src/services/loanService.test.ts` and `src/services/loanMatrixService.test.ts` (as well as `confirmSalaryReconciliation` in `src/services/salaryImportService.test.ts`) still mock `supabase.from`/`supabase.rpc` instead of global `fetch`/`apiFetch`; left outside Plan 101.2 `files_modified` for dedicated unit-test alignment.
- `src/services/setoranService.ts`, `src/services/koperasiService.ts`, `src/components/loans/LoanDetailModal.tsx` (line 371 auto-repair fallback), and `revert_active_loans_to_pending` RPC in `src/pages/admin/ApprovalPinjaman.tsx` still reference Supabase outside Plan 101.2 `files_modified`.
- Pre-existing unrelated uncommitted changes in the working tree (`src/App.tsx`, `src/services/memberService.ts`, `functions/api/auth/*`, `dist/index.html`, etc.) were left untouched.
