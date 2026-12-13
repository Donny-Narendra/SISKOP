---
phase: 117
plan: 4
completed_at: 2026-12-14T06:16:00+07:00
duration_minutes: 15
---

# Summary: Plan 117.4 — Cutover Angsuran FIFO, Batch, Cancel Pembayaran, Audit Mode, & Bulk Import ke Engine 1

## Results
- 2/2 tasks completed
- All verifications passed (`npx tsc -p functions/tsconfig.json --noEmit`, `npx tsc --noEmit`, `npx vitest run` on 4 related suites / 84 tests, and static zero-`"Gagal Debet"` / zero-`audit_logs` / zero-legacy-writes checks)

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Cutover `functions/api/loans/repayments.ts` ke Engine 1 FIFO, Consolidated Cash Flow, Audit Mode, & Cancel Pembayaran | `69ade214` | ✅ |
| 2 | Cutover `functions/api/loans/import.ts` ke Engine 1 Chunked Batch | `c7681e85` | ✅ |

## Deviations Applied
- **[Rule 1 - Bug / Schema & Engine Signature Accuracy]** Matched actual D1 table/column names (`anggota` with `nama`, not `members.name`) in `functions/api/loans/import.ts`, and matched exact `src/shared/engines/loanScheduleEngine.ts` signatures (`nextState.loan_type_code`, iterative full-term `applyFifoLoanPayment(state, { ref, paymentDate, accountingPeriod, method, notes })`, and `applyTopUpOrClearanceSettlement(state, { ref, settlementDate, accountingPeriod, kind, closedReason, method, notes })`) in both `repayments.ts` and `import.ts`.
- **[Rule 2 - Missing Critical / Backward Compatibility & Race Prevention]** In `repayments.ts`, retained `'cancel_payment'` as an alias routing to `handleCancelPembayaran` (which strictly uses `'cancel_pembayaran'` / `'Cancel Pembayaran'` in responses and errors), kept `JOIN anggota` on single-loan `SELECT` + read-only `loan_schedules` fallback for legacy UUID `schedule_id`s + `PENDING_RESIGNED -> READY_TO_RESIGN` batch check (`syncHooks.test.ts` compatibility), aggregated `cash_flow` decrements by `reference_id` before calling `prepareDecrementOrDeleteLoanConsolidatedCashFlowStmt` so multi-member batch cancels sum accurately, and guarded against active replacement loans (`refinanced_loan_id = loan.id`) and in-batch reopen collisions in addition to `checkActiveSameTypeLoan`.

## Files Changed
- `functions/api/loans/repayments.ts` — Replaced all writes to `loan_schedules`, `loan_repayments`, `loan_installments`, and `audit_logs` with Engine 1 `loans` state & JSON mutations (`applyFifoLoanPayment`, `applyTopUpOrClearanceSettlement`, `cancelLoanPayment`, `buildUpdateLoanEngineStmt`); added `GET /api/loans/repayments` (from `payment_history_json` + virtual schedules), `POST` single/multi-month FIFO/`pelunasan`/`bulk_settle`/`batch_fifo`/`matrix_bulk_settle` (~1.000 members with 1 consolidated `cash_flow` per `(year, month, satker)` and `PINJ-BATCH-...` ref), Audit Mode (`record_cash_flow: false` / `audit`), `cancel_pembayaran` (`POST` & `DELETE`, ~20 members with `409 Conflict` guard on `uq_loans_active_member_type`), `executeChunkedBatch`, and 1x `sync_versions('active_loans')`.
- `functions/api/loans/import.ts` — Removed all `loan_schedules` / `loan_repayments` / `audit_logs` writes; pre-loaded `anggota`, `loan_types`, and existing `loans` into in-memory `Map`s (0 N+1), validated partial-unique `(member_id, loan_type_code)` across DB and in-file rows (allowing parallel different `loan_type_code` loans, rejecting `409` on active duplicates), initialized Engine 1 `loans` state + FIFO payment history via `createLoanEngineState` + `applyFifoLoanPayment`, consolidated optional `cash_flow` via `prepareUpsertLoanConsolidatedCashFlowStmt`, and executed via `executeChunkedBatch` with 1x `sync_versions('active_loans')`.

## Verification
- `npx tsc -p functions/tsconfig.json --noEmit`: ✅ Passed (exit code 0)
- `npx tsc --noEmit`: ✅ Passed (exit code 0)
- `npx vitest run functions/api/members/syncHooks.test.ts src/utils/initialLoansParser.test.ts src/shared/engines/loanScheduleEngine.test.ts src/services/loanService.test.ts`: ✅ Passed (4 files, 84/84 tests)
- `Select-String -Path "functions\api\loans\repayments.ts" -Pattern "Gagal Debet|audit_logs|loan_schedules|loan_repayments|loan_installments|INSERT OR REPLACE"`: ✅ Passed (0 `"Gagal Debet"`, 0 `audit_logs`, 0 `loan_installments`, 0 `INSERT OR REPLACE`, 0 `loan_repayments` queries/writes, and only read-only `SELECT ... FROM loan_schedules` fallback)
- `Select-String -Path "functions\api\loans\import.ts" -Pattern "Gagal Debet|audit_logs|loan_schedules|loan_repayments|loan_installments|INSERT OR REPLACE"`: ✅ Passed (0 code references; only doc/comment text stating 0 writes)

## Deferred
- Comprehensive Engine 1 endpoint integration tests (including batch FIFO ~1.000 members, `cancel_pembayaran` 409 conflict guard, and `import.ts` parallel loans) are scoped to Wave 6 (`117-11-PLAN.md`, `functions/api/loans/engine1Loans.test.ts`).
