---
phase: 119
plan: 7
completed_at: 2026-12-14T17:01:14+07:00
duration_minutes: 15
---

# Summary: Plan 119.7 — Monthly Closing 3-Status Rules & 3-Engine Integration (`monthly-closing/*`)

## Results
- `3/3` tasks completed and committed atomically
- Upgraded `functions/api/monthly-closing/preview.ts`, `save.ts`, and `index.ts` to support all 3 member statuses (`ACTIVE`, `RESIGNED_DEBT`, `RESIGNED`), compute post-cutover deposit/loan/receivable mutations natively from 3-Engine JSON (`member_deposits.monthly_summary_json`, `loans.payment_history_json`/`monthly_summary_json`, `flexible_credits`), persist `closing_sisa_kliring` and `shu_accrued_payable`, and balance `Aktiva = Passiva` to Rp 0 across clearance, partial payoff, final payoff, and `M+1` auto-drop
- `0` queries/writes to `audit_logs`, `0` writes to legacy tables, `0` `INSERT OR REPLACE` statements
- All verifications passed (`vitest` new 3-status lifecycle tests + full `functions/` suite `18` files / `131` tests, `tsc -p functions/tsconfig.json --noEmit`, `npm run build`)

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Upgrade `monthly-closing/preview.ts` for 3-engine JSON mutations, 3-status rules, `closingSisaKliring`, and `shuAccruedPayable` | `3ce72b40` | ✅ |
| 2 | Update `monthly-closing/save.ts` and `index.ts` to persist and return `RESIGNED_DEBT`, `closing_sisa_kliring`, and `shu_accrued_payable` | `d569689a` | ✅ |
| 3 | Add Vitest lifecycle tests (`M, M+1, M+2, M+3`) and fix Engine 2 `yearly_summary_json` opening guard | `68e41d30` | ✅ |

## Deviations Applied
- **[Rule 1 - Bug] Fixed Engine 2 `yearly_summary_json` opening balance bleed when previewing earlier months of the same year**: When an Engine 2 deposit account had `monthly_summary_json` starting in `2026-02` (`e2.earliestPeriod = '2026-02'`) and `yearly_summary_json` populated for `2026`, previewing `2026-01` in bootstrap mode previously matched `Number(y) <= year` and imported the full-year `2026` balance into January, double-counting savings in February roll-forward. Tightened the fallback filter in `functions/api/monthly-closing/preview.ts` to `Number(y) < year` (strictly prior years only) and prevented `md.balance` fallback when `e2` (`monthly_summary_json`) already exists for the account.

## Files Changed
- `functions/api/monthly-closing/preview.ts` — Expanded `MonthlyMemberSummaryStatus` (`'ACTIVE' | 'RESIGNED' | 'RESIGNED_DEBT'`), added `closingSisaKliring` on `MonthlyMemberSummaryRowD1` and `totalSisaKliringReceivable` + `shuAccruedPayable` on `MonthlyClosingSnapshotD1`; queried `member_settlements`, Engine 2 JSON (`member_deposits.monthly_summary_json`, `yearly_summary_json`), Engine 1 JSON (`loans.payment_history_json`, `monthly_summary_json`, `yearly_summary_json`), `fiscal_year_closings`, and `PEMBAYARAN_TITIPAN_SHU` cash outflows; implemented 3-status inclusion rules preserving `RESIGNED_DEBT` `closingSisaKliring`/`closingLoan` in Tabel 3B while zeroing savings/store-credit/failed-debit, showing `RESIGNED` once in exit/payoff month at Rp 0 and auto-dropping in `M+1`, and including `shuAccruedPayable` in `totalLiabilities` so `totalAssets === totalPassiva`.
- `functions/api/monthly-closing/save.ts` — Persisted `shu_accrued_payable` in `monthly_closings` (`INSERT` + `ON CONFLICT DO UPDATE`) and `closing_sisa_kliring` + 3-status `member_status` in `monthly_member_summaries` (`INSERT` + dirty-checked `ON CONFLICT DO UPDATE`).
- `functions/api/monthly-closing/index.ts` — Fixed `mapMonthlyMemberSummaryRow` to preserve `'RESIGNED_DEBT'` alongside `'RESIGNED'` and `'ACTIVE'`, and mapped `closing_sisa_kliring` and `shu_accrued_payable` into API responses.
- `functions/api/monthly-closing/__tests__/monthlyClosing3Status.test.ts` — Added end-to-end Vitest coverage across `Jan` (`M-2`), `Feb` (`M-1`), `Mar` (`M` Deficit B clearance -> `RESIGNED_DEBT`), `Apr` (`M+1` partial `SISA_KLIRING` payment + `PEMBAYARAN_TITIPAN_SHU`), `May` (`M+2` final payoff -> `RESIGNED`), and `Jun` (`M+3` auto-drop), plus bootstrap historical reconstruction after payoff and non-debt `RESIGNED` auto-drop, asserting `Aktiva = Passiva` (diff Rp 0), invariant `totalEquity`, `0` `audit_logs` touches, and `0` legacy table writes.

## Verification
- `npx vitest run functions/api/monthly-closing/__tests__/monthlyClosing3Status.test.ts`: ✅ Passed (`1` file, `2/2` tests passed)
- `npx tsc -p functions/tsconfig.json --noEmit`: ✅ Passed (exit code `0`)
- `npx vitest run functions/`: ✅ Passed (`18` files, `131/131` tests passed)
- `npm run build`: ✅ Passed (`dist/` built cleanly in `1.46s`)
- Static audit check (`git grep -n -i -E "audit_logs|writeAuditLog|INSERT OR REPLACE" functions/api/monthly-closing/preview.ts functions/api/monthly-closing/save.ts functions/api/monthly-closing/index.ts`): ✅ Passed (`0` executable matches; only a non-writing comment in `save.ts:435`)

## Deferred
None.
