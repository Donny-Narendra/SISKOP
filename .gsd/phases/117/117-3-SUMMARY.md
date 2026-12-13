---
phase: 117
plan: 3
completed_at: 2026-12-14T06:08:00+07:00
duration_minutes: 10
---

# Summary: Plan 117.3 — Approval Engine 1 (Top-Up Ordering), Reject, Products, Revert-Pending, & Archive Pruner

## Results
- 3/3 tasks completed
- All verifications passed (`npx tsc -p functions/tsconfig.json --noEmit`, `npx tsc --noEmit`, `npx vitest run functions/api/loans/products.test.ts`, and static zero-audit/zero-legacy-schedule verification)

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Cutover `functions/api/loans/[id]/approve.ts` ke Engine 1 (Tenor 200+ bln & CRITICAL Top-Up Ordering) | `f19b5334`, `59dc3a67` | ✅ |
| 2 | Bersihkan `reject.ts`, `products.ts`, & `revert-pending.ts` dari `audit_logs` dan tabel jadwal lama | `443ae060` | ✅ |
| 3 | Buat endpoint admin `functions/api/loans/prune-summaries.ts` untuk `pruneArchivedLoanMonthlySummary` | `c7b5df1e` | ✅ |

## Deviations Applied
- **[Rule 1 - Bug / Schema Accuracy]** The plan text referenced `disbursement_date`, `rejection_reason`, `rejected_at`, and `rejected_by`, which do not exist in the `loans` schema (`migrations/0002_members_savings_loans.sql` + `0017_three_engine_schema_expand.sql`). Used actual D1 `loans` columns (`disbursed_at`, `approved_at`, `start_date`, `transaction_date`, `created_at`, `notes`) across `approve.ts`, `reject.ts`, `revert-pending.ts`, and `prune-summaries.ts`, and kept `approved_at = effectiveDate` so `hydrateLoanEngineState` and `pruneArchivedLoanMonthlySummaryInD1` resolve the intended approval year consistently on backdated approvals.
- **[Rule 1 - Bug / Engine Signature & Top-Up Guard]** Matched the exact snake_case input contract of `createLoanEngineState` and `settlementDate` input of `applyTopUpOrClearanceSettlement` in `src/shared/engines/loanScheduleEngine.ts`, added a pre-Engine-1 fallback hydration guard if a legacy active old loan had `paid_terms_count > 0` without `payment_history_json`, and added a defensive `else if` branch (`59dc3a67`) in `approve.ts` to close unclosed zero-balance old loans (`status -> 'paid'`, `closed_reason = 'TOPUP_SETTLED'`) before activating the new loan against `uq_loans_active_member_type`.
- **[Rule 2 - Missing Critical / Backward Compatibility]** Preserved existing bulk reset (`{ confirmation_phrase: 'RESET PINJAMAN' }`) in `functions/api/loans/revert-pending.ts` for `ApprovalPinjaman.tsx` while also supporting optional single-loan `{ loan_id }` revert, enforcing the 409 guard when any target loan already has `paid_terms_count > 0`, `paid_principal > 0`, or non-empty `payment_history_json`. Updated `products.ts` `DELETE` usage check to match `loan_type_code` as well as `loan_type_id` without altering the 3-binding query contract expected by `products.test.ts`.

## Files Changed
- `functions/api/loans/[id]/approve.ts` — Replaced `loan_schedules`/`loan_repayments`/`audit_logs` writes with O(1) Engine 1 `loans` state updates (`createLoanEngineState`, `applyTopUpOrClearanceSettlement`), strict Top-Up ordering (`old -> paid` before `new -> active` in `executeChunkedBatch`), consolidated `cash_flow`, parallel different-type allowance (`409` on same-type non-Top-Up), and `1x` `sync_versions('active_loans')` bump.
- `functions/api/loans/[id]/reject.ts` — Removed `writeAuditLog` import and call; retained `'pending'` validation, `[DITOLAK]` notes append (accepting `reason`/`rejection_reason`/`notes`), and HTTP 200 response.
- `functions/api/loans/products.ts` — Removed `writeAuditLog` imports and calls across all HTTP methods; extended `DELETE` reference check to include `loan_type_code` while keeping `products.test.ts` and `BAYAR_SENDIRI` compatible.
- `functions/api/loans/revert-pending.ts` — Removed `audit_logs`, `loan_schedules`, and `loan_repayments` queries/deletions; added Engine 1 recorded-payment `409` guard via `parseLoanPaymentHistoryJson`; reset Engine 1 columns + `cash_flow` + `sync_versions('active_loans')`.
- `functions/api/loans/prune-summaries.ts` — Added admin `GET` (single `GROUP BY` year eligibility overview) and `POST` (validating 4-digit non-future `year`, calling `pruneArchivedLoanMonthlySummaryInD1`, returning `409` when `blocked` by active loans in that year, `200` on prune) with zero `audit_logs` or legacy table writes.

## Verification
- `npx tsc -p functions/tsconfig.json --noEmit`: ✅ Passed (exit code 0)
- `npx tsc --noEmit`: ✅ Passed (exit code 0)
- `npx vitest run functions/api/loans/products.test.ts`: ✅ Passed (1 file, 6/6 tests)
- `Select-String -Path "functions/api/loans/[id]/approve.ts","functions/api/loans/[id]/reject.ts","functions/api/loans/products.ts","functions/api/loans/revert-pending.ts","functions/api/loans/prune-summaries.ts" -Pattern "audit_logs|writeAuditLog|loan_schedules|loan_repayments|loan_installments|disbursement_date"`: ✅ Passed (0 matches)

## Deferred
- Comprehensive Engine 1 endpoint integration tests (including `approve.ts` 200-month/Top-Up ordering, `revert-pending.ts`, and `prune-summaries.ts`) are scoped to Wave 6 (`117-11-PLAN.md`, `functions/api/loans/engine1Loans.test.ts`).
