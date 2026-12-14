---
phase: 119
plan: 2
completed_at: 2026-12-14T09:12:00Z
---

# Summary: Plan 119.2 — Pure Clearance Engine & D1 Atomic Closeout Orchestrator

## Results
- 3/3 tasks completed and committed atomically
- Pure 3-engine clearance calculation engine (`applyDepositClearanceCloseout` + `src/shared/engines/clearanceEngine.ts`) and D1 atomic batch closeout orchestrator (`functions/lib/clearanceEngineD1.ts`) implemented with zero `audit_logs` or legacy table queries/writes
- All verifications passed (`npx tsc --noEmit`, `npx tsc -p functions/tsconfig.json --noEmit`, `npx vitest run src/shared/engines/__tests__/clearanceEngine.test.ts`, full `src/shared/engines/` + `engine2Deposits.test.ts` suite: 5 test files / 34 tests passing, and static scan confirming 0 forbidden table references)

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Add `applyDepositClearanceCloseout` to `depositSummaryEngine.ts` and `is_terminated` dirty-check D1 update to `depositEngineD1.ts` | `1a9fe4d5` | ✅ |
| 2 | Create pure `src/shared/engines/clearanceEngine.ts` | `6025248e` | ✅ |
| 3 | Create D1 clearance helper `functions/lib/clearanceEngineD1.ts` and Vitest unit tests | `86667bb3` | ✅ |

## Deviations Applied
- **[Rule 3 - Blocking] Updated positional SQL mock bindings in `functions/api/deposits/engine2Deposits.test.ts`**: Adding `is_terminated = ?` to `buildUpdateMemberDepositEngineStmt()` in `functions/lib/depositEngineD1.ts` shifted the positional `bindings` array destructured by the in-memory D1 mock in `functions/api/deposits/engine2Deposits.test.ts`. Updated that mock handler to read `isTerminated` right after `status` and track `target.is_terminated` changes so all 7 existing Engine 2 tests continue passing.

## Files Changed
- `src/shared/engines/depositSummaryEngine.ts` — Added `assertValidIsoDate()` and `applyDepositClearanceCloseout(deposit, settlementDate, ref?)`, which legally drains 100% of `POKOK`, `WAJIB`, `BELANJA`, and `LEBARAN` balances regardless of `usage_mode`, rebuilds `monthly_summary` & `yearly_summary`, and transitions `status` to `'CLOSED'` (while preserving `applyDepositWithdrawal()` restrictions for non-clearance flows).
- `functions/lib/depositEngineD1.ts` — Updated `buildUpdateMemberDepositEngineStmt()` to persist `is_terminated = 1` when `status === 'CLOSED'` (`0` when `'ACTIVE'`) with dirty-check `OR COALESCE(is_terminated, 0) != ?`.
- `functions/api/deposits/engine2Deposits.test.ts` — Aligned mock D1 `UPDATE member_deposits` binding destructuring with the new `is_terminated = ?` column.
- `src/shared/engines/clearanceEngine.ts` — Created pure integer-Rupiah clearance engine exporting `canonicalizeDepositTypeCode`, `buildFrozenShuBasisSavings`, `buildFrozenShuBasisUsaha`, `allocateDeficitWaterfall` (`BON_TOKO -> DANA_TALANGAN -> BAYAR_SENDIRI -> Non-Reguler Scheduled Loans -> REGULER Scheduled Loans`, verifying `total_residual === Math.max(0, total_obligations - total_savings_pool)`), `classifySettlementType`, and `computeClearancePreview`.
- `functions/lib/clearanceEngineD1.ts` — Created `ClearanceHttpError`, `loadMember3EngineClearancePreview`, and `executeMemberAtomicClearance` supporting `SURPLUS`, `IMPAS`, `DEFICIT_PAID`, and `DEFICIT_INSTALLMENT` (manual `due_date` required, creating 1 `SISA_KLIRING` cycle + `'RESIGNED_DEBT'` + 0 `cash_flow`) inside a single atomic `db.batch()`, freezing `shu_basis_savings_json` & `shu_basis_usaha_json` prior to zeroing deposits, bumping `sync_versions` (`anggota`, `member_deposits`, `active_loans`, `flexible_credits`), marking `fiscal_monthly_summaries` dirty, and refreshing `dashboard_metrics`.
- `src/shared/engines/__tests__/clearanceEngine.test.ts` — Added 4 Vitest unit test suites covering `applyDepositClearanceCloseout` across all `usage_mode` values, pre-closeout SHU basis freezing & code canonicalization, deterministic 5-tier deficit waterfall ordering & exact residual invariant, and integrated 4-mode `computeClearancePreview`.

## Verification
- `npx tsc --noEmit` — ✅ Passed (exit code 0)
- `npx tsc -p functions/tsconfig.json --noEmit` — ✅ Passed (exit code 0)
- `npx vitest run src/shared/engines/__tests__/clearanceEngine.test.ts` — ✅ Passed (4/4 tests)
- `npx vitest run src/shared/engines/ functions/api/deposits/engine2Deposits.test.ts` — ✅ Passed (5 test files, 34/34 tests)
- `Select-String` static scan on `depositSummaryEngine.ts`, `clearanceEngine.ts`, `depositEngineD1.ts`, `clearanceEngineD1.ts` — ✅ Zero matches for `audit_logs`, `INSERT OR REPLACE`, or legacy tables (`deposit_transactions`, `loan_schedules`, `loan_repayments`, `loan_installments`, `store_credit_*`, `failed_debit*`, `member_clearance_logs`)

## Deferred
- None (endpoint cutover in `functions/api/settlements/*` and D1 integration harness tests are scoped to Plan `119-3`).
