---
phase: 116
plan: 2
completed_at: 2026-12-14T01:10:00+07:00
duration_minutes: 9
---

# Summary: Plan 116.2 — Deposit Transactions, Batch, & Bulk Import Engine 2 Cutover

## Results
- 2/2 tasks completed and committed atomically
- All TypeScript checks (`functions/tsconfig.json` and root `tsconfig.json`), `depositSummaryEngine.test.ts`, production build (`npm run build`), and zero-`audit_logs` / zero-`deposit_transactions`-writes static audits passed

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Cut over `functions/api/deposits/transactions.ts` to Engine 2 with `BELANJA` block, consolidated `cash_flow`, and `cancel pembayaran` | `46423876` | ✅ |
| 2 | Create `functions/api/deposits/batch.ts` and cut over `functions/api/deposits/import.ts` to Engine 2 with consolidated `cash_flow` | `f1a64214` | ✅ |

## Deviations Applied
None — executed as planned.

## Files Changed
- `functions/api/deposits/transactions.ts` — Removed `writeAuditLog` import and all `audit_logs` calls; stopped all writes/deletes to `deposit_transactions`; enforced HTTP 400 withdrawal rejection on `KHUSUS_BELANJA_POS` (`BELANJA`) and `TIDAK_DITARIK` via `buildWithdrawalBlockedMessage`; migrated regular withdrawal to `applyDepositWithdrawal` + atomic `WHERE id = ? AND balance >= ?` guard; migrated `POST` single/batch deposits to bulk prefetch + `applyDepositIn` + `replace_period` `out`-preserving reset + consolidated `cash_flow` (`prepareUpsertConsolidatedCashFlowStmt`) + `buildUpdateMemberDepositEngineStmt` via `executeChunkedBatch`; migrated `DELETE` (`cancel pembayaran`, zero `"gagal debet"`) to support `(member_deposit_id, period_year, period_month, amount?, ref?)`, `batch_ref` + `member_ids`, and read-only legacy `id`/`ids` lookup with `cancelDepositPayment` + consolidated `cash_flow` reversal + `sync_versions('member_deposits')` bump.
- `functions/api/deposits/batch.ts` — Created dedicated Engine 2 consolidated batch deposit and `cancel_pembayaran` endpoint (`POST` and `DELETE`) with `requireAdmin` enforcement on cancellations, bulk prefetch, auto-provisioning of missing `member_deposits` rows, `applyDepositIn` / `cancelDepositPayment` via `executeChunkedBatch(..., 40)`, Satker-grouped consolidated `cash_flow` (`reference_id = batchRef` or `${batchRef}-${satkerSlug}` for multi-Satker batches with `transaction_date = getEffectivePeriodDateIso(periodYear, periodMonth)`), `sync_versions('member_deposits')` bump, 0 `deposit_transactions` references, and 0 `audit_logs` writes/queries.
- `functions/api/deposits/import.ts` — Cut over all 3 modes (`opening_balance_sync`, `matrix_overwrite`, and `salary_deduction` / `opening_balance`) to Engine 2 (`member_deposits` + `monthly_summary_json` / `yearly_summary_json`), removing all `INSERT`/`DELETE` statements on `deposit_transactions`; preserved post-cutoff months and `out` totals on `opening_balance_sync` & `matrix_overwrite` (with `preserve_opening_cutoff` support and read-only `delete_tx_ids` subtraction); consolidated `cash_flow` by `(batchRef / satker, period)` via `prepareUpsertConsolidatedCashFlowStmt`; and bumped `sync_versions('member_deposits')` when rows change (`deposit_types` too if newly seeded).

## Verification
- `npx tsc -p functions/tsconfig.json --noEmit`: ✅ Passed (exit 0)
- `npx tsc --noEmit`: ✅ Passed (exit 0)
- `npm run build`: ✅ Passed (`vite build` exit 0)
- `npx vitest run src/shared/engines/depositSummaryEngine.test.ts`: ✅ Passed (`1 test file, 3 tests passed`)
- Static audit (`Select-String` across `transactions.ts`, `batch.ts`, `import.ts` for `writeAuditLog|audit_logs|gagal\s*debet|INSERT\s+INTO\s+deposit_transactions|UPDATE\s+deposit_transactions|DELETE\s+FROM\s+deposit_transactions|INSERT\s+OR\s+REPLACE|DROP\s+TABLE`): ✅ 0 matches; `Select-String` for `deposit_transactions` confirms 0 occurrences in `batch.ts` and strictly read-only `FROM deposit_transactions` `SELECT` lookups in `transactions.ts` (`replace_period` legacy `cash_flow` fallback & `DELETE` legacy archive `id`/`ids` lookup) and `import.ts` (`matrix_overwrite` legacy `delete_tx_ids` read-only lookup).

## Deferred
- Updating `functions/api/sync/mutationHooks.test.ts` (`opening_balance_sync` mock DB & `member_deposits` sync bump expectations) and adding dedicated backend handler Vitest suites for `transactions.ts`, `batch.ts`, and `import.ts` are covered by Plan `116-9` (`116-9-PLAN.md`) and were intentionally not edited out-of-scope in this plan.
