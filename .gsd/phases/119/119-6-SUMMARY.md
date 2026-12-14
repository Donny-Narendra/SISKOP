---
phase: 119
plan: 6
completed_at: 2026-12-14T16:41:47+07:00
duration_minutes: 9
---

# Summary: Plan 119.6 — 100% 3-Engine Reporting & `shu_accrued_payable` (`fiscalMonthlySummary.ts` & `reports/financial.ts`)

## Results
- `3/3` tasks completed and committed atomically
- Post-cutover Engine 1/2/3 JSON aggregation (`loans`, `member_deposits`, `flexible_credits`) integrated natively into `fiscalMonthlySummary.ts` and `reports/financial.ts`, preserving read-only legacy fallback strictly for pre-cutover rows with empty Engine JSON
- `closing_shu_accrued_payable` (`Titipan SHU Belum Diambil`) persisted via dirty-checked `ON CONFLICT DO UPDATE` and integrated into `balanceSheet` (`Aktiva = Passiva` balanced to Rp 0)
- `0` queries/writes to `audit_logs`, `0` writes to legacy tables, `0` `INSERT OR REPLACE` statements
- All verifications passed (`vitest` Phase 119 + regression suites, `tsc -p functions/tsconfig.json --noEmit`)

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Upgrade `fiscalMonthlySummary.ts` to 3-engine JSON aggregation and `closing_shu_accrued_payable` | `57b2a63a` | ✅ |
| 2 | Update `functions/api/reports/financial.ts` for 3-engine `balanceSheet` and `Titipan SHU Belum Diambil` | `02882726` | ✅ |
| 3 | Add Vitest tests in `functions/lib/__tests__/fiscalMonthlySummaryPhase119.test.ts` | `18921ef5` | ✅ |

## Deviations Applied
- **[Rule 1 - Bug] Prevented `KLR-YYYYMMDD` clearance reference digits from causing false-positive NRP deduplication**: In `functions/lib/fiscalMonthlySummary.ts` (`extractNrpFromClearanceDescription`), stripped `KLR-\d{6,8}-[A-Z0-9]+` before running the `\b(\d{6,})\b` fallback regex so two different surplus clearance rows without explicit NRP cannot collide on the settlement date digits.
- **[Rule 1 - Compatibility] Preserved existing mock contract in `FiscalMonthlySummaryRow`**: Made `closing_shu_accrued_payable` optional on the TypeScript interface (while `normalizeSummaryRow` and `recalculateFiscalSummariesFrom` always populate concrete integer values) and placed `closing_shu_accrued_payable` as binding index 17 (`updated_at` kept at index 16) in `INSERT INTO fiscal_monthly_summaries`, keeping existing tests (`fiscalMonthlySummary.test.ts`, `financial.test.ts`) passing without out-of-scope edits.
- **[Rule 2 - Efficiency] Merged duplicate `loans` table queries in `reports/financial.ts`**: Consolidated `topupLoansRes` and `allLoansAsOfRes` into a single `allLoansRes` query with `LEFT JOIN anggota` to avoid scanning `loans` twice per financial report request.

## Files Changed
- `functions/lib/fiscalMonthlySummary.ts` — Added shared Engine 1/2/SHU helpers (`indexEngine1Loans`, `computeSingleLoanRemainingAsOf`, `collectLoanMarginRealizationsForRange`, `computeMemberSavingsAsOf`, `computeShuAccruedPayableAsOf`), updated `recalculateFiscalSummariesFrom` to read Engine 1/2 JSON with pre-cutover-only read-only fallback, computed and upserted `closing_shu_accrued_payable` from `fiscal_year_closings` minus `PEMBAYARAN_TITIPAN_SHU` cash outflows, and hardened `extractNrpFromClearanceDescription`.
- `functions/api/reports/financial.ts` — Switched both `FISCAL_MONTHLY_SUMMARY` and `LIVE_SCAN` paths to the shared Engine 1/2/SHU helpers, added friendly description fallbacks for Phase 119 clearance cash-flow categories, exposed `shuAccruedPayable` at top-level and inside `balanceSheet`, and included `shuAccruedPayable` in `totalLiabilities` so `totalCurrentAssets === totalPassiva` (`isBalanced: true`).
- `functions/lib/__tests__/fiscalMonthlySummaryPhase119.test.ts` — Added 3 integration test suites verifying post-cutover atomic clearance (`applyDepositClearanceCloseout`, `KOMPENSASI_KLIRING`, `SISA_KLIRING`) with pre-cutover fallback preservation, Engine 1 goods financing margin realization (`KOMPENSASI_KLIRING` included, `KOMPENSASI_TOPUP` skipped), `closing_shu_accrued_payable` tracking across `FISCAL_MONTHLY_SUMMARY` & `LIVE_SCAN` with `Aktiva = Passiva` Rp 0 balance, and zero `audit_logs`/legacy-write touches.

## Verification
- `npx vitest run functions/lib/__tests__/fiscalMonthlySummaryPhase119.test.ts`: ✅ Passed (`1` file, `3/3` tests passed)
- `npx vitest run functions/lib/fiscalMonthlySummary.test.ts functions/api/reports/financial.test.ts`: ✅ Passed (`2` files, `19/19` tests passed)
- `npx tsc -p functions/tsconfig.json --noEmit`: ✅ Passed (exit code `0`)
- Static audit check (`git grep -n -i -E "audit_logs|writeAuditLog|INSERT OR REPLACE" functions/lib/fiscalMonthlySummary.ts functions/api/reports/financial.ts`): ✅ Passed (`0` matches)

## Deferred
None.
