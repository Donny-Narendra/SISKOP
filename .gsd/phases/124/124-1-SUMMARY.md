---
phase: 124
plan: 1
completed_at: 2026-12-17T09:29:00+07:00
---

# Summary: Plan 124.1 — Backend On-Demand SARGable 3-Engine Consistency Diagnostics & Deterministic Repair

## Results
- 3/3 tasks completed and committed atomically
- 0 new D1 migrations; 0 `--remote` commands; 0 references/queries/writes to legacy tables (`loan_schedules`, `loan_repayments`, `deposit_transactions`, `store_credit_payments`, `store_credit_schedules`, `failed_debits`, `failed_debit_transactions`) or `audit_logs`
- `EXPLAIN QUERY PLAN` on `siskop-db --local` confirmed index `SEARCH` on both `sales` (`idx_sales_status_tx_date`) and `cash_flow` (`idx_cash_flow_transaction_date`)
- All backend Vitest suites (`26/26` files, `182/182` tests) and `npx tsc -p functions/tsconfig.json --noEmit` passed with exit code 0

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Rewrite `GET /api/audit-orphan/scan` for SARGable 4-category 3-Engine consistency checks | `83e67a2f` | ✅ |
| 2 | Refactor `POST /api/audit-orphan/sync` to deterministic 3-Engine summary repair only (0 deletes, 0 legacy, 0 `audit_logs`) | `cabb3804` | ✅ |
| 3 | Verify `EXPLAIN QUERY PLAN` on `siskop-db --local` and add backend Vitest suites for `scan.ts` and `sync.ts` | `8de7ee43` | ✅ |

## Deviations Applied
- **[Rule 3 - Blocking] Aligned 3 existing backend integration tests calling `auditOrphanScanGet` (`functions/api/loans/engine1Loans.test.ts`, `functions/api/flexible-credits/engine3FlexibleCredits.test.ts`, `functions/api/flexible-credits/__tests__/sisaKliringTransition.test.ts`)**:
  - Updated their mock D1 SQL matchers to support SARGable `WHERE transaction_date >= ? AND transaction_date <= ?` on `cash_flow` and `WHERE sale_status = 'completed' AND transaction_date >= ? AND transaction_date <= ?` on `sales` (plus `FROM loans` selector in `engine1Loans.test.ts`),
  - Updated their `scanBody` assertions from legacy `{ items, summary: { totalCount, cashFlowOrphanCount, missingSyncCount } }` to Phase 124's `{ year, totalIssues, summaryByCategory, issues, summary: { totalCount } }` and strict 0-legacy-read assertions,
  - Fixed incomplete test fixture drift caught by the new consistency checks (`blkLoan.payment_history_json` on closed loan in `engine1Loans.test.ts`, and `total_out_all_time: 500_000` on closed deposit `md-closed-1` in `sisaKliringTransition.test.ts`).

## Files Changed
- `functions/api/audit-orphan/scan.ts` — Rewrote `onRequestGet` and exported pure `analyzeEngineConsistency` plus 4-category `ConsistencyCategory` / `ConsistencyIssue` / `ConsistencyScanResult` types, `requireAdmin`, `Cache-Control: no-store`, WIB `?year=YYYY` validation, SARGable `sales` & `cash_flow` predicates, bounded cross-year `sales` lookup, and 0 legacy/`audit_logs` references.
- `functions/api/audit-orphan/sync.ts` — Rewrote `onRequestPost` to enforce `requireAdmin` + `Cache-Control: no-store`, reject legacy actions with HTTP 400, strip all `DELETE` and `audit_logs` logic, and implement deterministic `repair_engine_summaries` using `hydrate*` + `rebuild*` + dirty-check `buildUpdate*EngineStmt`, selective `sync_versions` bumps (`meta.changes > 0`), `fiscal_monthly_summaries.needs_recalc = 1`, and `safeRecalculateDashboardMetrics`.
- `functions/api/audit-orphan/__tests__/auditOrphanScan.test.ts` — Added Vitest suite testing auth guards, `?year=` validation, `Cache-Control: no-store`, SARGable SQL & bindings, 0 legacy/`audit_logs` touches (both runtime and source guard), anomaly detection across all 4 checks, and 0 false positives on healthy 3-Engine datasets.
- `functions/api/audit-orphan/__tests__/auditOrphanSync.test.ts` — Added Vitest suite testing auth guards, HTTP 400 on legacy/invalid actions, deterministic repair + round-trip `scan.ts` verification (`0` issues after repair), dirty-check `WHERE` no-op skipping, selective `sync_versions` bumps, `fiscal_monthly_summaries.needs_recalc = 1`, safe skipping of empty-JSON/non-deterministic rows, and 0 `DELETE` / 0 legacy / 0 `audit_logs` touches.
- `functions/api/loans/engine1Loans.test.ts`, `functions/api/flexible-credits/engine3FlexibleCredits.test.ts`, `functions/api/flexible-credits/__tests__/sisaKliringTransition.test.ts` — Aligned `auditOrphanScanGet` mocks, fixtures, and assertions with Phase 124 schema.

## Verification
- `npx wrangler d1 execute siskop-db --local --command "EXPLAIN QUERY PLAN SELECT id, sale_number, member_id, paid_cash, total_amount, payment_scheme, sale_status, transaction_date, created_at FROM sales WHERE sale_status = 'completed' AND transaction_date >= '2026-01-01' AND transaction_date <= '2026-12-31'"`: ✅ `SEARCH sales USING INDEX idx_sales_status_tx_date (sale_status=? AND transaction_date>? AND transaction_date<?)`
- `npx wrangler d1 execute siskop-db --local --command "EXPLAIN QUERY PLAN SELECT id, direction, amount, category, reference_id, description, transaction_date, created_at FROM cash_flow WHERE transaction_date >= '2026-01-01' AND transaction_date <= '2026-12-31'"`: ✅ `SEARCH cash_flow USING INDEX idx_cash_flow_transaction_date (transaction_date>? AND transaction_date<?)`
- `npx vitest run functions/api/audit-orphan/__tests__/auditOrphanScan.test.ts`: ✅ `1 passed` (`5 passed`)
- `npx vitest run functions/api/audit-orphan/__tests__/auditOrphanSync.test.ts`: ✅ `1 passed` (`3 passed`)
- `npx vitest run functions/api/loans/engine1Loans.test.ts functions/api/flexible-credits/engine3FlexibleCredits.test.ts functions/api/flexible-credits/__tests__/sisaKliringTransition.test.ts`: ✅ `3 passed` (`16 passed`)
- `npx vitest run functions`: ✅ `26 passed` (`182 passed`)
- `npx tsc -p functions/tsconfig.json --noEmit`: ✅ Exit code 0

## Deferred
- Frontend service, UI, sidebar/shortcut alignment, frontend tests, and full 5-gate verification are scoped to Wave 2 (`.gsd/phases/124/124-2-PLAN.md`).
