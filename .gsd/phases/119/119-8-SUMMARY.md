---
phase: 119
plan: 8
completed_at: 2026-12-14T17:12:23+07:00
duration_minutes: 12
---

# Summary: Plan 119.8 — Year-End RAT Ex-Member SHU (`PENDING_RAT`), `SISA_KLIRING` Auto-Offset, Titipan SHU (`ACCRUED_PAYABLE`), & Loan Pruning

## Results
- `3/3` tasks completed and committed atomically
- `computeYearEndPreviewD1` and `executeYearEndClosingD1` upgraded to 3-Engine JSON (`member_deposits`, `loans`, `flexible_credits`) with read-only legacy fallback preserved strictly for pre-cutover rows
- Ex-members with `member_settlements.shu_eligible_year = Y AND shu_status = 'PENDING_RAT'` (`RESIGNED` & `RESIGNED_DEBT`) merged into RAT using frozen `shu_basis_savings_json` & `shu_basis_usaha_json` without duplicate IDs and excluded in year `Y + 1`
- Automatic `KOMPENSASI_SHU` offset against active `SISA_KLIRING` (0 `cash_flow` for offset), atomic `RESIGNED_DEBT -> RESIGNED` upgrade + `sync_versions('anggota')` bump on full payoff, `ACCRUED_PAYABLE` (`Titipan SHU Belum Diambil`) + `claim_accrued_shu`, Engine 2 `CREDIT_SAVINGS` & `prior_adjustment` (0 `deposit_transactions` writes), and `pruneArchivedLoanMonthlySummaryInD1` executed on close
- All verifications passed (`vitest` Phase 119 RAT + Phase 119 reporting regression suites, `tsc -p functions/tsconfig.json --noEmit`, static forbidden-write audit)

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Upgrade `computeYearEndPreviewD1` in `year-end/index.ts` to 3-engine data and include `PENDING_RAT` ex-members | `bc8f4c35` | ✅ |
| 2 | Upgrade `executeYearEndClosingD1`, `claim_accrued_shu`, Engine 2 `CREDIT_SAVINGS`, and loan pruning | `4c44c669` | ✅ |
| 3 | Add Vitest tests in `functions/api/year-end/__tests__/yearEndExMemberShu.test.ts` | `687c1a63` | ✅ |

## Deviations Applied
- **[Rule 1 - Bug] Preserved `fiscal_year_closings.shu_accrued_payable` as immutable closing snapshot on `claim_accrued_shu`**: Because `computeShuAccruedPayableAsOf` (used across `functions/lib/fiscalMonthlySummary.ts`, `functions/api/reports/financial.ts`, and `functions/api/monthly-closing/preview.ts`) calculates remaining `Titipan SHU Belum Diambil` as `SUM(fiscal_year_closings.shu_accrued_payable) - SUM(cash_flow PEMBAYARAN_TITIPAN_SHU)`, decrementing `fiscal_year_closings.shu_accrued_payable` inside `claim_accrued_shu` would double-subtract every claim and break historical `Aktiva = Passiva` balances. Instead, `claim_accrued_shu` inserts the `PEMBAYARAN_TITIPAN_SHU` `cash_flow` `out` row, updates `shu_member_distributions.payout_status = 'PAID'` and `member_settlements.shu_status = 'DISTRIBUTED'`, and marks `fiscal_monthly_summaries` dirty, while `computeYearEndPreviewD1` reports live remaining unpaid `shuAccruedPayable` for closed years from unpaid `ACCRUED_PAYABLE` distribution rows.
- **[Rule 1 - Bug] Fixed `extractNrpFromClearanceDescription` reference-digit collision & aligned Engine 2 helper name**: Stripped `KLR-\d{6,8}-[A-Z0-9]+` before the fallback `\b(\d{6,})\b` regex in `functions/api/year-end/index.ts` (matching `fiscalMonthlySummary.ts`), and used `applyDepositIn` / `rebuildDepositSummaries` from `src/shared/engines/depositSummaryEngine.ts` (the canonical Engine 2 functions in this codebase, rather than `applyDepositPayment` mentioned in the plan).

## Files Changed
- `functions/api/year-end/index.ts` — Upgraded `computeYearEndPreviewD1` to read Engine 1/2/3 JSON, merge `PENDING_RAT` ex-members with frozen SHU basis, preview `SISA_KLIRING` auto-offsets and `prunedLoansCandidateCount`; upgraded `executeYearEndClosingD1` for `KOMPENSASI_SHU` (`RESIGNED_DEBT -> RESIGNED`), `ACCRUED_PAYABLE` (`shu_accrued_payable` & `member_settlements` tracking), Engine 2 `CREDIT_SAVINGS` (0 `deposit_transactions` writes, never crediting closed ex-member accounts), `pruneArchivedLoanMonthlySummaryInD1` across eligible years; upgraded `prior_adjustment` `MEMBER_SAVINGS` to Engine 2 `member_deposits` (0 `deposit_transactions` writes); added `claim_accrued_shu` POST action.
- `functions/api/year-end/__tests__/yearEndExMemberShu.test.ts` — Added 5 integration test suites verifying `ACTIVE` + `PENDING_RAT` merging without duplicates, `KOMPENSASI_SHU` + `RESIGNED_DEBT -> RESIGNED` + `Y+1` exclusion, `ACCRUED_PAYABLE` + `claim_accrued_shu` + `computeShuAccruedPayableAsOf` consistency, Engine 2 `CREDIT_SAVINGS` + `prior_adjustment` (`INCREASE` & `DECREASE`) with 0 `deposit_transactions`, `pruneArchivedLoanMonthlySummaryInD1` preserving `yearly_summary_json`, and zero `audit_logs`/legacy writes.

## Verification
- `npx vitest run functions/api/year-end/__tests__/yearEndExMemberShu.test.ts`: ✅ Passed (`1` file, `5/5` tests passed)
- `npx vitest run functions/lib/__tests__/fiscalMonthlySummaryPhase119.test.ts`: ✅ Passed (`1` file, `3/3` tests passed)
- `npx tsc -p functions/tsconfig.json --noEmit`: ✅ Passed (exit code `0`)
- Static audit check (`Select-String` on `functions/api/year-end/index.ts` for `audit_logs|writeAuditLog|INSERT OR REPLACE|deposit_transactions|loan_|store_credit|failed_debit` writes): ✅ Passed (`0` matches)

## Deferred
None.
