---
phase: 104
plan: 1
completed_at: 2026-12-06T09:40:00Z
---

# Summary: Plan 104.1 — Migrasi Skema 0005 & Cloudflare Pages Functions API untuk Dashboard, Laporan Keuangan Terpadu, Tutup Bulan Berjenjang, & Tutup Buku RAT (D1)

## Results
- 3/3 tasks completed
- D1 migration `0005_year_end_schema_alignment.sql` applied cleanly to both `--local` and `--remote` (`siskop-db`)
- All 8 Cloudflare Pages Functions endpoints created and verified with `npx tsc -p functions/tsconfig.json --noEmit` (exit code 0)

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Create Migration `0005_year_end_schema_alignment.sql`, Dashboard KPI Endpoint (`/api/dashboard`), and Integrated Financial Report Endpoint (`/api/reports/financial`) | `e5c7a2b1` | ✅ |
| 2 | Create Roll-Forward Monthly Closing & Cascade Refresh D1 Endpoints (`/api/monthly-closing/*`) | `2a3659ca` | ✅ |
| 3 | Create Year-End RAT/SHU & Prior-Year Adjustment D1 Endpoints (`/api/year-end`, `/api/year-end/preview`, `/api/year-end/close`) | `6491d365` | ✅ |

## Deviations Applied
None — executed as planned.

## Files Changed
- `migrations/0005_year_end_schema_alignment.sql` — Standard SQLite `ALTER TABLE` additions on `rat_shu_settings` (6 AD/ART percentage columns + `shu_distribution_basis`) and `fiscal_year_closings` (6 AD/ART percentage columns + 6 AD/ART amount columns + `shu_distribution_basis`), plus `CREATE TABLE IF NOT EXISTS prior_year_adjustments` and `idx_prior_year_adjustments_closed_year`.
- `functions/api/dashboard.ts` — `GET /api/dashboard` computing real-time D1 KPIs (`activeMembersCount`, `stats`, `savingsBreakdown`, `totalActiveLoanReceivable`, `totalStoreCreditReceivable`, `cashVaultBalance`, 12-month `monthlyMutationChart`, `recentPendingLoans`, `commitmentStats`, `paidOffLoansCount`) and admin-only `?action=backup` (`version: '2.0-d1'`, excluding `users.password_hash`).
- `functions/api/reports/financial.ts` — `GET /api/reports/financial` computing `startDate..endDate` reports using effective `transaction_date`: `monthly_closings` prior-month opening balance lookup with `live_scan` fallback, `SALDO_AWAL*` isolation into `openingBalance`, `KLIRING_ANGGOTA_KELUAR` deduplication, Top-Up multi-term consolidation with `subRows`, SHU calculation (`sale_items.qty * buy_price`, financing margin, stock opname impact, OPEX), and 2-sided `balanceSheet` (`Aktiva = Passiva`).
- `functions/api/monthly-closing/index.ts` — `GET /api/monthly-closing` returning `monthly_closings` by `fiscalYear` and optional `monthly_member_summaries` joined with `anggota` (`satker`, `nomor_referensi`).
- `functions/api/monthly-closing/preview.ts` — `GET /api/monthly-closing/preview` and exported `calculateMonthlySnapshotD1(db, year, month)` implementing `M-1 -> M` Roll-Forward (including Dec Y-1 -> Jan Y with January YTD reset), `RESIGNED` zero-closing and `M+1` omission rules, `unpaidSupplierDebt` from `purchases`, and 2-sided Balance Sheet reconciliation.
- `functions/api/monthly-closing/save.ts` — `POST /api/monthly-closing/save` (`requireAdmin`) enforcing sequential month validation (`400` when `M > 1` while `M-1` is unapproved), chunked `executeChunkedBatch(..., 40)` upserts without writing to `audit_logs`, and Soft Archive Cascade Refresh (`M+1..12`) preserving meeting minutes metadata.
- `functions/api/year-end/index.ts` — `GET` & `POST /api/year-end` plus exported `computeYearEndPreviewD1` and `executeYearEndClosingD1`: SHU preview from latest `monthly_closings` / `monthly_member_summaries` snapshots (with live fallback), liquidity breakdown (`REALIZED_CASH` vs `ACCRUAL`), AD/ART settings CRUD, atomic year-end closing (`409` duplicate guard, optional Bon Toko offset + plan `paid_off` sync, `CASH_PAYOUT` / `CREDIT_SAVINGS` settlement, `OPENING_BALANCE_NEW_YEAR` audit marker), and post-RAT `prior_year_adjustments` (`CASH_VAULT`, `MEMBER_SAVINGS`, `RESERVE_EQUITY`).
- `functions/api/year-end/preview.ts` — `GET /api/year-end/preview` supporting `?year=YYYY`, `?basis=`, and AD/ART percentage override query parameters.
- `functions/api/year-end/close.ts` — `POST /api/year-end/close` (`requireAdmin`) delegating atomic year-end execution to `executeYearEndClosingD1`.

## Verification
- `npx wrangler d1 migrations apply siskop-db --local`: ✅ Passed (`0005_year_end_schema_alignment.sql`, 23 commands executed)
- `npx wrangler d1 migrations apply siskop-db --remote`: ✅ Passed (`0004_member_deposits_balance.sql` & `0005_year_end_schema_alignment.sql`, 23 commands executed)
- `npx wrangler d1 migrations list siskop-db --local`: ✅ Passed (`No migrations to apply`)
- `npx tsc -p functions/tsconfig.json --noEmit`: ✅ Passed (exit code 0)

## Deferred
- Frontend migration (`src/services/dashboardService.ts`, `AdminDashboard.tsx`, `DashboardSimpanan.tsx`, `laporan-keuangan/index.tsx`, `monthlyClosingService.ts`, `yearEndClosingService.ts`, `TutupBuku.tsx`), `supabaseClient` import audit, Vite production build, and live E2E verification on `wrangler pages dev` + D1 local are scheduled in Plan `104-2-PLAN.md` (Wave 2).
