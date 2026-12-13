---
phase: 116
plan: 5
completed_at: 2026-12-14T01:31:43+07:00
duration_minutes: 10
---

# Summary: Plan 116.5 — Compliance, Matrix, Setoran, Billing, Batch, & Payroll Services Cutover

## Results
- 2/2 tasks completed and committed atomically
- TypeScript check (`npx tsc --noEmit`) and all targeted service + UI Vitest suites passed with exit code 0

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Cut over `complianceService.ts` & `savingsMatrixService.ts` to Engine 2 JSON + synced cache + zero `audit_logs` | `7910a926` | ✅ |
| 2 | Cut over `setoranService.ts`, `savingsBillingService.ts`, `batchUpdateService.ts`, & `salaryImportService.ts` to Engine 2 + cache discipline | `792e467a` | ✅ |

## Deviations Applied
- `[Rule 1 - Bug]` In `src/services/setoranService.ts`, avoided adding new runtime imports from `./depositManagementService` for `getRealtimeMemberDeposits`/`parseMonthlySummary` because `src/services/setoranService.test.ts` partially mocks `./depositManagementService` (`ensureMandatoryDepositsAndEnroll` only). Instead called `apiFetch('/api/deposits?view=all&member_id=...&realtime=1')` directly and imported `parseDepositSummaryJson` from `../shared/engines/depositSummaryEngine`.
- `[Rule 2 - Missing Critical]` Updated `src/services/savingsMatrixService.test.ts` (replacing the 3 obsolete `/api/audit-logs` assertions with Engine 2 `monthly_summary_json` + read-only archive reconstruction tests) and added Engine 2 regression tests across `complianceService.test.ts`, `savingsMatrixService.test.ts`, `setoranService.test.ts`, `savingsBillingService.test.ts`, `batchUpdateService.test.ts`, and `salaryImportService.test.ts`.

## Files Changed
- `src/services/complianceService.ts` — Updated `getSavingsComplianceAvailableYears` and `getComplianceMatrixData` to read `getSyncedMemberDeposits()` and `getDepositTypes()` with automatic fallback to `/api/deposits?view=all` when Engine 2 summaries are absent or unmocked; mapped `monthly_summary_json` (`in`, `out`, `end_bal`, `paid`, `refs`) into `paymentsByMember`/`withdrawalsByMember`/`openingBalances` (`priorSummary`), preserving `paid: true` when `BELANJA` or `LEBARAN` balance/end_bal reaches Rp 0; read `netSavingsByMember` and `additionalSavingsBalance` from `acc.balance`; added `invalidateMasterCache('member_deposits')` to `importSavingsMatrixLedger` and `payMemberPrincipalSavings` and passed Engine 2 `refs` into `extraCodes` for read-only `KS` register generation.
- `src/services/savingsMatrixService.ts` — Removed the `/api/audit-logs` query from `getMonthAuditHistory` (0 `audit_logs` queries) and reconstructed period entries from Engine 2 `monthly_summary_json` (`refs`, `in`, `out`, `paid`) combined with read-only archive rows from `/api/deposits?view=transactions`; updated `bulkCheckAllUpToCurrentMonth` and `reconcileSingleMemberDeposit` to read `monthly_summary_json` and skip already-paid Engine 2 months idempotently even with 0 `deposit_transactions` rows; added `invalidateMasterCache('member_deposits')` after `saveMonthDepositWithEvidence`, `cancelMonthDepositWithReason`, `bulkCheckAllUpToCurrentMonth`, and `reconcileSingleMemberDeposit` mutations; and enforced `"cancel_pembayaran"` / `"Cancel pembayaran"` terminology in `cancelMonthDepositWithReason`.
- `src/services/setoranService.ts` — Updated `calculateMemberCumulativeBills` to fetch `/api/deposits?view=all&member_id=...&realtime=1`, resolve `POKOK` totals and routine monthly `paid` status primarily from `monthly_summary_json` (`bucket.in`, `bucket.paid`) and `total_in_all_time` / `balance` with `transactions` fallback only when Engine 2 summaries are empty, and invalidate `'member_deposits'` cache after `processMemberPayment` deposits succeed.
- `src/services/savingsBillingService.ts` — Updated `getAggregateSavingsBills` to use `getSyncedMemberDeposits()` and `getDepositTypes()` (falling back to `/api/deposits?view=all` when unmocked/lacking summaries), resolve `POKOK` and routine monthly `paid` status from `monthly_summary_json` (`bucket.in`, `bucket.paid`) and `total_in_all_time`, pass `batch_ref` + `reference_no` on `paySavingsBillArrears`, and invalidate `'member_deposits'` cache after payment.
- `src/services/batchUpdateService.ts` — Updated `buildSavingsTemplateRows`, `generateSavingsBatchTemplate`, and `parseBatchUpdateFile` to read synced `member_deposits` and Engine 2 `monthly_summary_json` (`bucket.in`, `bucket.paid`) + `total_in_all_time`/`balance` for POKOK; passed deterministic `batch_ref` (`BATCH-${year}-${month}`) on `POST /api/deposits/import`; and invalidated `'member_deposits'` cache after savings `executeBatchUpdate`.
- `src/services/salaryImportService.ts` — Updated `exportPayrollBillingBySatkerExcel` to read paid/settled savings for `(year, month)` from `getSyncedMemberDeposits()` `monthly_summary_json` (in addition to `periodDepositTxs` archive fallback) and `getDepositTypes()`.
- `src/services/complianceService.test.ts`, `src/services/savingsMatrixService.test.ts`, `src/services/setoranService.test.ts`, `src/services/savingsBillingService.test.ts`, `src/services/batchUpdateService.test.ts`, `src/services/salaryImportService.test.ts` — Updated and added Engine 2 + zero-`audit_logs` + cache invalidation unit tests.

## Verification
- `npx tsc --noEmit`: ✅ Passed (exit 0)
- `npx vitest run src/services/complianceService.test.ts src/services/savingsMatrixService.test.ts src/services/savingsMatrixService.lebaran.test.ts`: ✅ Passed (`3 test files passed, 102 tests passed`)
- `npx vitest run src/services/setoranService.test.ts src/services/savingsBillingService.test.ts src/services/batchUpdateService.test.ts src/services/salaryImportService.test.ts`: ✅ Passed (`4 test files passed, 71 tests passed`)
- `npx vitest run src/services/complianceService.test.ts src/services/savingsMatrixService.test.ts src/services/savingsMatrixService.lebaran.test.ts src/services/setoranService.test.ts src/services/savingsBillingService.test.ts src/services/batchUpdateService.test.ts src/services/salaryImportService.test.ts src/pages/admin/ComplianceMatrix.test.tsx src/pages/admin/SetoranPage.test.tsx src/components/compliance/SavingsLedgerMatrixModal.test.tsx`: ✅ Passed (`10 test files passed, 279 tests passed`)

## Deferred
- `src/services/salaryImportService.ts` retains pre-existing `Tunggakan Gagal Debet` column/query logic (`/api/failed-debits`) in `exportPayrollBillingBySatkerExcel`, which belongs to Engine 3 (Phase 117) and was left out of scope for Plan `116-5`.
