---
phase: 117
plan: 5
completed_at: 2026-12-13T23:25:00Z
---

# Summary: Plan 117.5 — Cutover Konsumen Sekunder (POS, Store Credit, Dashboard, Laporan Lunas, & Audit-Orphan)

## Results
- 2 tasks completed
- All verifications passed (`tsc`, backend & frontend `vitest` suites, static `audit_logs` & `loan_schedules` checks)

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Cutover `pos/checkout.ts`, `store-credit/index.ts`, `dashboardMetrics.ts`, & `reports/paid-off-loans.ts` | `13df8743` | ✅ |
| 2 | Pastikan 0 False-Positive Engine 1 pada `functions/api/audit-orphan/scan.ts` | `6e09789b` | ✅ |

## Deviations Applied
- `[Rule 1 - Bug]` In `functions/api/pos/checkout.ts` and `functions/api/store-credit/index.ts`, adjusted the `SELECT` column list to match the actual D1 `loans` schema (`loan_type_id`, `tenor`, `agreed_tenor_months`, `disbursed_at`, `approved_at`, `transaction_date`, `created_at`, plus `lt.code AS lt_code`) instead of non-existent column names (`loan_type`, `tenor_months`, `disbursement_date`) mentioned in the plan draft.
- `[Rule 1 - Bug]` In `functions/api/reports/paid-off-loans.ts`, added a `PAID_OFF_CANDIDATE_WHERE` guard so un-backfilled active loans with default `remaining_principal = 0` and positive `sisa_pinjaman` are not treated as paid off, synthesized in-memory virtual settlement schedules for legacy `paid` rows lacking `payment_history_json`, and left `principal_portion`/`margin_portion` as `null` on `GOODS_MARKUP` virtual items so `paidOffLoansReportService.ts` computes markup splits accurately.

## Deferred
- `src/services/orphanAuditService.ts` runs client-side `analyzeOrphanRecords(res.dataset)` when `dataset` is present in the `/api/audit-orphan/scan` response; updating client-side orphan analysis for `payment_history_json` refs is outside `117-5-PLAN.md` scope and left for frontend service cutover.
- `src/services/paidOffLoansReportService.ts` and `src/pages/admin/LaporanPinjamanLunas.tsx` badge UI for `closed_reason` (`TOPUP_SETTLED` vs `NORMAL_PAID`) are outside `117-5-PLAN.md` `files_modified` and ready to consume the new backend payload fields (`closed_reason`, `is_topup_settled`, `eligiblePruneYears`).

## Files Changed
- `functions/api/pos/checkout.ts` — Replaced `loan_schedules` due-amount query with Engine 1 `loans` query + `computeMemberMonthlyLoanDueFromRows` and integer `toIntRupiah` rounding.
- `functions/api/store-credit/index.ts` — Replaced `loan_schedules` due-amount query in `member-financials` mode with Engine 1 `loans` query + `computeMemberMonthlyLoanDueFromRows` and `toIntRupiah`.
- `functions/lib/dashboardMetrics.ts` — Replaced `loan_schedules` / `loan_repayments` joins with Engine 1 `loans` reads (`hydrateLoanEngineState`, `generateVirtualLoanSchedule`, `parseLoanPaymentHistoryJson`) while preserving the `DashboardMetricsRow` output shape.
- `functions/api/reports/paid-off-loans.ts` — Removed `loan_schedules` / `loan_repayments` SQL queries, hydrated Engine 1 fields (`closed_at`, `closed_reason`, `paid_terms_count`, `paid_principal`, `monthly_installment`, `last_installment_amount`, `payment_history_json`, `monthly_summary_json`, `yearly_summary_json`, `loan_type_code`), synthesized virtual schedules/repayments via `loanEngineD1`, and returned `closed_reason` plus `eligiblePruneYears` / `pruneYearSummaries`.
- `functions/api/audit-orphan/scan.ts` — Added Engine 1 columns (including `payment_history_json`) to the `loans` scan query, parsed `entry.ref` into `validLoanPaymentRefs` via `parseLoanPaymentHistoryJson`, validated Engine 1 `loan_repayment`, `loan_disbursement`, `loan_topup_compensation`, and `PINJ-BATCH-*` / `PINJ-TOPUP-*` / `PINJ-DISB-*` cash flows without `loan_schedules` / `loan_repayments` rows, and safeguarded section 7 hybrid checks while preserving real orphan detection.

## Verification
- `npx tsc -p functions/tsconfig.json --noEmit`: ✅ Passed (exit code 0)
- `npx tsc --noEmit`: ✅ Passed (exit code 0)
- `npx vitest run functions/api/pos/checkoutBelanja.test.ts src/pages/admin/AdminDashboard.test.tsx src/pages/admin/LaporanPinjamanLunas.test.tsx`: ✅ Passed (3 files, 32 tests)
- `npx vitest run src/services/orphanAuditService.test.ts src/pages/admin/AuditDataOrphan.test.tsx`: ✅ Passed (2 files, 23 tests)
- Static check (`Select-String`) on all 5 modified files: ✅ 0 `audit_logs` references; 0 `loan_schedules` / `loan_repayments` queries in `pos/checkout.ts`, `store-credit/index.ts`, `dashboardMetrics.ts`, and `reports/paid-off-loans.ts`.
