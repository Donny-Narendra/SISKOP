---
phase: 118
plan: 7
completed_at: 2026-12-14T09:14:00+07:00
---

# Summary: Plan 118.7 — Konsumen Sekunder Backend (Laporan Keuangan, Tutup Bulan/Tahun, Dashboard, & Reset)

## Results
- 3/3 tasks completed and committed atomically.
- Cut over all Mesin 3 (`BON_TOKO`, `DANA_TALANGAN`, `BAYAR_SENDIRI`, `SISA_KLIRING`) reads across `functions/lib/fiscalMonthlySummary.ts`, `functions/api/reports/financial.ts`, `functions/api/monthly-closing/preview.ts`, `functions/api/dashboard.ts`, and `functions/api/year-end/index.ts` onto `flexible_credits` (`additions_json` & `installments_json` filtered as-of date boundaries, with safe pre-cutover fallback only for unmigrated archive records/members).
- Cut over `functions/api/year-end/index.ts` SHU debt offset (`executeYearEndClosingD1`) to update `flexible_credits` (`BON_TOKO`) via `applyFlexibleCreditInstallment` (`method: 'kompensasi_shu_rat'`) + `buildUpdateFlexibleCreditEngineStmt` + `buildBumpFlexibleCreditsSyncStmt` inside `executeChunkedBatch`, with 0 writes to `store_credit_*` and 0 `audit_logs` reads/writes.
- Updated `functions/api/pos/settings.ts` and `functions/api/system/reset.ts` to clear `flexible_credits` (only `BON_TOKO` in POS `reset_history`; all `flexible_credits` in system `reset_transactional` & `reset_all_members`) and atomically bump `sync_versions('flexible_credits')`, with 0 `audit_logs` writes/queries.

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Cutover pembaca piutang Mesin 3 di `reports/financial.ts`, `fiscalMonthlySummary.ts`, & `monthly-closing/preview.ts` | `78d7a06a` | ✅ |
| 2 | Cutover `functions/api/dashboard.ts` & `functions/api/year-end/index.ts` ke `flexible_credits` | `e51e42b5` | ✅ |
| 3 | Perbarui `functions/api/pos/settings.ts` & `functions/api/system/reset.ts` untuk `flexible_credits` (0 `audit_logs`) | `7169712c` | ✅ |

## Deviations Applied
- None — executed as planned.

## Files Changed
- `functions/lib/fiscalMonthlySummary.ts` — Added exported `analyzeFlexibleCreditsForPeriod` helper parsing `additions_json` and `installments_json` via `parseFlexibleCreditAdditionsJson` / `parseFlexibleCreditInstallmentsJson` from `src/shared/engines/flexibleCreditEngine.ts`, and updated `recalculateFiscalSummariesFrom` to read `flexible_credits` for `closing_bon_receivable` (`BON_TOKO`, preventing double-counting against POS `sales.paid_credit` / `store_credit_payments`) and `closing_loan_receivable` (`BAYAR_SENDIRI`, `SISA_KLIRING`).
- `functions/api/reports/financial.ts` — Added `flexible_credits` query using `analyzeFlexibleCreditsForPeriod(..., endDate)`, updated `storeCreditSummary` (`BON_TOKO` + unmigrated fallback), `totalFailedDebitReceivable` (`DANA_TALANGAN` + unmigrated fallback), `loanReceivableSummary` (`BAYAR_SENDIRI` & `SISA_KLIRING`), and exposed additive `flexibleCreditSummary` so `balanceSheet` (`Aktiva = Passiva`) stays balanced against `PENCAIRAN_BAYAR_SENDIRI` and `TALANGAN_GAGAL_DEBET` cash outflows.
- `functions/api/monthly-closing/preview.ts` — Added `flexible_credits` query using `analyzeFlexibleCreditsForPeriod(..., monthEndDate, monthStartDate)`, sourcing monthly movements and closing balances for `BON_TOKO`, `DANA_TALANGAN`, `BAYAR_SENDIRI`, and `SISA_KLIRING` (with fallback only for members/rows not in `flexible_credits`) while keeping POS shopping totals (`memberMonthlyShoppingMap` / `memberYtdShoppingScanMap`) from `sales`.
- `functions/api/dashboard.ts` — Added `flexible_credits` to `?action=backup` export (`backupData.flexible_credits`) and aggregated active balances by `credit_type` from `flexible_credits` in `onRequestGet` (without falling back to legacy `sales.paid_credit` when `BON_TOKO` cycles exist as `PAID`), adding `BAYAR_SENDIRI` + `SISA_KLIRING` to `totalActiveLoanReceivable` and returning `totalFailedDebitReceivable` and `flexibleCreditSummary`.
- `functions/api/year-end/index.ts` — Updated `computeAnnualShuLiquidityD1`, `computeYearEndPreviewD1`, and `getActiveStoreCreditByMemberD1` to read `flexible_credits`; replaced legacy `store_credit_payments`/`store_credit_schedules`/`store_credit_installment_plans` writes in `executeYearEndClosingD1` with `applyFlexibleCreditInstallment` + `buildUpdateFlexibleCreditEngineStmt` + `buildBumpFlexibleCreditsSyncStmt` via `executeChunkedBatch`; removed `writeAuditLog` import and both calls.
- `functions/api/pos/settings.ts` — Added `DELETE FROM flexible_credits WHERE credit_type = 'BON_TOKO'` and atomic `bumpSyncVersionStmt(..., 'flexible_credits')` to `reset_history`, and removed `writeAuditLog` import and both calls.
- `functions/api/system/reset.ts` — Added `'flexible_credits'` to `PREVIEW_TABLES`, `TRANSACTIONAL_TABLES_DELETE_ORDER`, `ALL_MEMBERS_TABLES_DELETE_ORDER`, and `reset_all_members` `cash_flow` reference/category cleanup (`%TALANGAN%`, `%BAYAR_SENDIRI%`), added atomic `bumpSyncVersionStmt(..., 'flexible_credits')` in both reset actions, and removed `writeAuditLog` import and both calls.

## Verification
- `npx tsc -p functions/tsconfig.json --noEmit`: ✅ Passed (exit 0 after final edit)
- `npx tsc --noEmit`: ✅ Passed (exit 0 after final edit)
- `npx vitest run functions/api/reports/financial.test.ts functions/lib/fiscalMonthlySummary.test.ts`: ✅ Passed (2 files, 17 tests passed)
- `Select-String` compliance scan across all 7 modified files for `audit_logs|writeAuditLog|INSERT INTO store_credit_|UPDATE store_credit_|INSERT INTO failed_debit|UPDATE failed_debit|INSERT OR REPLACE`: ✅ Passed (`ALL_7_FILES_CLEAN`, 0 matches)
- Bundled runtime verification (`esbuild` + `node verify-118-7.mjs` in scratch): ✅ Passed (`ALL_118_7_EMPIRICAL_CHECKS_PASSED` — verified `reports/financial.ts` as-of date cutoff + zero double-counting + `isBalanced === true`, `monthly-closing/preview.ts` Mesin 3 roll-up & balance sheet, `dashboard.ts` backup + `PAID` `BON_TOKO` anti-fallback, `year-end/index.ts` SHU offset onto `flexible_credits` with `kompensasi_shu_rat` + `sync_versions` bump + 0 `store_credit_*` / `audit_logs` ops, and `pos/settings.ts` & `system/reset.ts` `flexible_credits` deletion + `sync_versions` bump).

## Deferred
- Adding dedicated Vitest cases covering populated `flexible_credits` rows inside `functions/api/reports/financial.test.ts` and `functions/lib/fiscalMonthlySummary.test.ts` (if desired beyond `engine3FlexibleCredits.test.ts`) belongs to `118-13-PLAN.md` / Wave 6 testing.
- `functions/api/reports/financial/recalculate.ts` (outside `118-7-PLAN.md` scope) still retains its existing `writeAuditLog` assertion in `functions/api/reports/financial.test.ts:986`.
