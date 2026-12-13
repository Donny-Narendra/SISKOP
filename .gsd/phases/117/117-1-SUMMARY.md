---
phase: 117
plan: 1
completed_at: 2026-12-13T22:57:00Z
duration_minutes: 8
---

# Summary: Plan 117.1 — Engine 1 Pure Extensions & D1 Helper Foundation (`loanEngineD1.ts`)

## Results
- 2/2 tasks completed and committed atomically on `main`
- All verification gates passed (`tsc --noEmit`, `tsc -p functions/tsconfig.json --noEmit`, `vitest run src/shared/engines/loanScheduleEngine.test.ts`, and local `tsx` smoke verification)

## Tasks Completed
| Task | Description | Commit | Status |
|---|---|---|---|
| 1 | Tambahkan safe JSON parsers & hydrator ke `src/shared/engines/loanScheduleEngine.ts` | `6e842f8d` | ✅ |
| 2 | Buat `functions/lib/loanEngineD1.ts` seragam dengan `depositEngineD1.ts` | `e3e2aaac` | ✅ |

## Deviations Applied
1. **[Rule 1 - Bug] Non-existent D1 `loans` columns (`paid_off_at`, `settled_amount`, `settled_date`, `disbursement_date`) omitted from SQL**
   - Verified actual local D1 `loans` table columns via `npx wrangler d1 execute siskop-db --local --command "PRAGMA table_info(loans);"` (40 columns total: 27 from `0002_members_savings_loans.sql` + 13 Engine 1 columns from `0017_three_engine_schema_expand.sql`).
   - Mapped settlement closure timestamps and reasons in `buildUpdateLoanEngineStmt` to the real columns `closed_at` and `closed_reason` (clearing both to `NULL` when reopening on `cancel_pembayaran`), and used `COALESCE(disbursed_at, approved_at, transaction_date, created_at)` instead of `disbursement_date` in `pruneArchivedLoanMonthlySummaryInD1` to prevent runtime `no such column` SQL errors.
2. **[Rule 3 - Blocking] `nowIso` not exported from `functions/lib/d1Helpers.ts`**
   - Read `functions/lib/d1Helpers.ts` and observed it exports `executeChunkedBatch`, `getEffectivePeriodDateIso`, `getTodayJakartaIso`, `toIntRupiah`, `normalizeSatker`, `parseJsonBody` (no `nowIso`).
   - Reused `new Date().toISOString()` default matching `functions/lib/depositEngineD1.ts` and `getTodayJakartaIso()` for `YYYY-MM-DD` date fallback.

## Files Changed
- `src/shared/engines/loanScheduleEngine.ts` — Added safe JSON parsers (`parseLoanPaymentHistoryJson`, `parseLoanMonthlySummaryJson`, `parseLoanYearlySummaryJson`), `normalizeLoanEngineStatus`, `periodToEffectiveDueDateIso`, `computeTermPeriodKey`, `formatVirtualLoanScheduleId`, `parseVirtualLoanScheduleId`, `HydrateLoanEngineRowInput`, and `hydrateLoanEngineStateFromRow` (preserving all existing pure Engine 1 exports).
- `functions/lib/loanEngineD1.ts` — Created shared Engine 1 D1 helper module with `LoanD1Row`, `toLoanD1Status`, `hydrateLoanEngineState`, `buildLoanRefPrefixSafeBatchRef`, `buildUpdateLoanEngineStmt` (optimistic `updated_at` + dirty-check `WHERE`), `prepareUpsertLoanConsolidatedCashFlowStmt`, `prepareDecrementOrDeleteLoanConsolidatedCashFlowStmt`, `checkActiveSameTypeLoan`, `listMemberActiveLoans`, `buildBumpActiveLoansSyncStmt`, `buildVirtualSchedulesForLoan`, `buildVirtualRepaymentsForLoan`, `computeMemberMonthlyLoanDueFromRows`, and `pruneArchivedLoanMonthlySummaryInD1`. Zero references to `audit_logs` and zero writes to `loan_schedules`, `loan_repayments`, or `loan_installments`.

## Verification
- `npx tsc -p functions/tsconfig.json --noEmit`: ✅ Passed (exit 0)
- `npx tsc --noEmit`: ✅ Passed (exit 0)
- `npx vitest run src/shared/engines/loanScheduleEngine.test.ts`: ✅ Passed (1 file, 5/5 tests)
- `Select-String` static check (`audit_logs|INSERT INTO loan_schedules|INSERT INTO loan_repayments|INSERT INTO loan_installments|INSERT OR REPLACE|Gagal Debet`): ✅ 0 forbidden references (`loanEngineD1.ts`: 0 hits; `loanScheduleEngine.ts`: only pre-existing JSDoc `(bukan "gagal debet")`)
- Empirical `npx tsx` smoke check (`smoke-117-1.ts` in brain scratch): ✅ Passed (`ALL_117_1_SMOKE_CHECKS_PASSED` covering 200-term virtual schedule, JSON fallback parsing, SQL `?` placeholder parity, monthly due computation, and prune blocked/unblocked batching)

## Deferred
- Adding dedicated unit tests for `hydrateLoanEngineStateFromRow` and `loanEngineD1.ts` helpers to `src/shared/engines/loanScheduleEngine.test.ts` and `functions/api/loans/engine1Loans.test.ts` is deferred to Phase 117 Wave 6 test plans (`files_modified` for 117-1 strictly scoped to `loanScheduleEngine.ts` and `loanEngineD1.ts`).
