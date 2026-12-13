---
phase: 117
plan: 2
completed_at: 2026-12-13T23:05:00Z
duration_minutes: 10
---

# Summary: Plan 117.2 — Cutover Read/Query, Pengajuan, Detail, Active-Same-Type, & Matrix API ke Engine 1

## Results
- 2/2 tasks completed and committed atomically on `main`
- All verification gates passed (`tsc -p functions/tsconfig.json --noEmit`, `tsc --noEmit`, `vitest run` on loan engine & service suites, and static SQL/terminology audit)

## Tasks Completed
| Task | Description | Commit | Status |
|---|---|---|---|
| 1 | Cutover `functions/api/loans/index.ts` & `functions/api/loans/[id].ts` ke Engine 1 | `8d333ad3` | ✅ |
| 2 | Cutover `functions/api/loans/active-same-type.ts` & `functions/api/loans/matrix.ts` ke Engine 1 | `05cb665a` | ✅ |

## Deviations Applied
None — executed as planned.

## Files Changed
- `functions/api/loans/index.ts` — Added `?scope=active` fast path for Engine 1 IndexedDB sync (`LOWER(l.status) = 'active'`, `member_name`/`member_nama`, `member_nrp`, `member_satker`, `loan_type_name`, plus all Engine 1 columns & parsed JSON), `?realtime=1` (`Cache-Control: no-store`), `?view=schedules` virtual schedules via `buildVirtualSchedulesForLoan`, pending Top-Up candidate summaries derived from Engine 1 `loans` without `loan_schedules` queries, parallel-loan support on different `loan_type_code` (including `BAYAR_SENDIRI`), `409` rejection on same-type active loan without `refinanced_loan_id` plus date validation against `next_unpaid_period`, Engine 1 column initialization on `INSERT` (`toIntRupiah`), `sync_versions('active_loans')` bump when inserted as `'active'`, and 0 `audit_logs` / 0 `loan_schedules` writes.
- `functions/api/loans/[id].ts` — Switched `GET /api/loans/:id` to hydrate 1-row Engine 1 state and return virtual `schedules` (`buildVirtualSchedulesForLoan`) and `repayments` (`buildVirtualRepaymentsForLoan`), parsed `payment_history`/`monthly_summary`/`yearly_summary`, `closed_reason`, and `refinanced_loan` with `Cache-Control: no-store`. Updated `PATCH`/`PUT` to maintain Engine 1 consistency (`monthly_installment`, `last_installment_amount`, `first_due_period`, `next_unpaid_period`, `remaining_principal`/`sisa_pinjaman`, administrative metadata) and bump `sync_versions('active_loans')` when active/running. Updated `DELETE` to allow safe admin deletion of `pending`/`draft`/`rejected`/`active` loans with zero payment history, clean up `cash_flow`, and bump `active_loans` without touching `audit_logs` or legacy schedule tables.
- `functions/api/loans/active-same-type.ts` — Replaced `loan_schedules` joins with `checkActiveSameTypeLoan` and `listMemberActiveLoans` + `hydrateLoanEngineState`, supporting both `loan_type_id` and `loan_type_code`, returning `parallel_active_loans`, `active_loan`, `settlement_amount`, `paid_count`, `remaining_count`, `paid_principal`, `min_allowed_date`, `min_allowed_disbursement_date`, and backward-compatible `summary` fields with `Cache-Control: no-store`.
- `functions/api/loans/matrix.ts` — Removed all queries to `loan_schedules` and `loan_repayments`; added filters (`satker`, `loan_type`/`loan_type_id`, `loan_type_code`, `include_paid`/`include_paid_off`, `search`, `unpaid_before`); projected yearly `months['01'..'12']` (`virt:${id}:${termNumber}`) via `generateVirtualLoanSchedule` alongside Engine 1 metadata, virtual `schedules`, virtual `repayments`, and `matrix` rows.

## Verification
- `npx tsc -p functions/tsconfig.json --noEmit`: ✅ Passed (exit 0)
- `npx tsc --noEmit`: ✅ Passed (exit 0)
- `npx vitest run src/shared/engines/loanScheduleEngine.test.ts functions/api/loans/products.test.ts src/services/loanService.test.ts src/services/loanMatrixService.test.ts`: ✅ Passed (4 test files, 127/127 tests)
- `Select-String -LiteralPath` static audit across all 4 modified files (`audit_logs|writeAuditLog|INSERT INTO loan_schedules|INSERT INTO loan_repayments|FROM loan_schedules|FROM loan_repayments|loan_installments|Gagal Debet|INSERT OR REPLACE`): ✅ Passed (0 matches)

## Deferred
- Adding backend HTTP integration tests covering these Engine 1 endpoints in `functions/api/loans/engine1Loans.test.ts` is deferred to Phase 117 Wave 6 test plans (`117-2-PLAN.md` `files_modified` strictly scoped to the 4 endpoint files).
