---
phase: 104
plan: 2
completed_at: 2026-12-06T09:35:00Z
---

# Summary: Plan 104.2 — Migrasi Frontend Dashboard, Laporan Keuangan, Tutup Bulan, & Tutup Buku RAT ke D1 APIs + Inventaris Supabase + Verifikasi E2E

## Results
- 3/3 tasks completed (`e34d9bd8`, `c0937a3e`, plus Task 3 static/build/E2E verification with 0 backend edits required)
- All Wave 5 production modules verified with **0** `supabaseClient|supabase.from|supabase.rpc|supabase.auth|@supabase/supabase-js` matches
- Full `src/` Supabase inventory captured cleanly for Phase 5 cutover (`104` total files: `43` production files including `src/lib/supabaseClient.ts` + `61` legacy `*.test.ts(x)` files)
- `npx tsc -p functions/tsconfig.json --noEmit`, `npm run typecheck`, `npm run build`, Vitest Wave-5 suites (`27/27` tests), and all 4 empirical E2E scenarios on `wrangler pages dev` + local D1 passed with exit code 0

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Migrate Dashboard, Backup, and Integrated Financial Reports (`dashboardService.ts`, `backupService.ts`, `koperasiService.ts` `getCommitmentStats`, `AdminDashboard.tsx`, `laporan-keuangan/index.tsx`) to `apiFetch` & audit `DashboardSimpanan.tsx` | `e34d9bd8` | ✅ |
| 2 | Migrate Monthly Closing, Year-End RAT/SHU, Update `dashboardService.test.ts`, Audit `MonthlyClosing.tsx`, and Scan Remaining `src/` Supabase Inventory | `c0937a3e` | ✅ |
| 3 | Run Typechecks, Vite Production Build, and Empirical 4-Scenario E2E Verification on `wrangler pages dev` + Local D1 (verification-only, no code changes needed) | `c0937a3e` (verified at HEAD) | ✅ |

## Deviations Applied
None — executed as planned. (`MonthlyClosing.tsx` and `DashboardSimpanan.tsx` required 0 edits after audit confirmed 0 direct `supabaseClient` imports and 100% preserved UI/export features; Task 3 required 0 backend edits after all 4 E2E scenarios passed on the Wave 1 endpoints.)

## Files Changed
- `src/services/dashboardService.ts` — Replaced `supabaseClient` with `apiFetch`, added `DashboardOverview` / `DashboardSavingsBreakdown` / `DashboardMonthlyMutationPoint` + `getDashboardOverview(month?, year?)`, kept `DashboardStats` & `fetchDashboardMetrics` alias, and wired `getDashboardStats()` to `GET /api/dashboard`.
- `src/services/backupService.ts` — Replaced `supabaseClient` pagination loops with `apiFetch('/api/dashboard?action=backup')` while preserving `BACKUP_TABLES` and `Promise<string>` Blob URL download contract.
- `src/services/koperasiService.ts` — Migrated `getCommitmentStats(month, year)` to `apiFetch('/api/dashboard?year=...&month=...')` with safe fallback while leaving non-Wave-5 domain functions untouched for Phase 5 cutover.
- `src/pages/admin/AdminDashboard.tsx` — Removed `supabaseClient`, `fetchAllPaginated`, `fetchTotalActiveLoanReceivable()`, and `fetchNetMemberSavings()`; wired `useEffect` to single-request `getDashboardOverview(currentMonth, currentYear)` while preserving `useCart().parkedTransactions.length` and `handleBackup()`.
- `src/pages/admin/laporan-keuangan/index.tsx` — Removed `supabaseClient`, `fetchAllPaginatedSafe`, and client-side `cashFlowAuditService` sync calls; added `fetchFinancialReport(startDate, endDate, unit)` calling `GET /api/reports/financial`; migrated `getCashFlowReport`, `getShuEstimation`, `fetchApprovedMonthlyClosingForPriorMonth`, `getOutstandingLoanReceivableSummary`, `getMemberSavingsLiabilitySummary`, and `getInventoryAssetSummary` to `apiFetch`; used single-fetch `fetchFinancialReport` inside `LaporanKeuanganContent.fetchData()`; preserved 100% of pure exported functions/types, Top-Up `subRows` consolidation, counterpart filters, and Excel/PDF exports.
- `src/services/monthlyClosingService.ts` — Replaced `supabaseClient` / `fetchAllPaginatedSafe` with `apiFetch` across `getMonthlyClosingsByYear`, `getMonthlyMemberSummaries`, `calculateMonthlySnapshot`, and `saveMonthlyClosing` (against `/api/monthly-closing`, `/api/monthly-closing/preview`, `/api/monthly-closing/save`) while preserving 100% of exported types and pure balance/snapshot/label helpers.
- `src/services/yearEndClosingService.ts` — Replaced `supabaseClient` with `apiFetch` across all 9 I/O functions (`getAnnualShuLiquidityBreakdown`, `getOrInitYearEndSettings`, `saveYearEndSettings`, `getFiscalYearClosing`, `getFiscalYearClosingsHistory`, `computeYearEndPreview`, `executeYearEndClosing`, `getPriorYearAdjustments`, `recordPriorYearAdjustment`) against `/api/year-end*` while preserving 100% of exported types and pure AD/ART/SHU helpers.
- `src/pages/admin/TutupBuku.tsx` — Removed `supabaseClient` import and updated `openAdjustmentModal` member dropdown lookup to use `getAnggota()` from `src/services/memberService.ts` (`GET /api/members`) with fallback to `preview.memberRows`.
- `src/services/dashboardService.test.ts` — Updated test suite to mock `../lib/apiClient` (`apiFetch`) instead of `supabaseClient`, covering `fetchDashboardMetrics === getDashboardStats`, `getDashboardStats()`, error fallback, and `getDashboardOverview()`.

## Verification
- Wave-5 `supabaseClient` scan (`Select-String`): ✅ **0 matches** across `dashboardService.ts`, `backupService.ts`, `AdminDashboard.tsx`, `DashboardSimpanan.tsx`, `laporan-keuangan/index.tsx`, `monthlyClosingService.ts`, `MonthlyClosing.tsx`, `yearEndClosingService.ts`, `TutupBuku.tsx`.
- `npx tsc -p functions/tsconfig.json --noEmit`: ✅ Passed (exit code 0)
- `npm run typecheck`: ✅ Passed (exit code 0)
- `npm run build`: ✅ Passed (`vite build` exit code 0, 2349 modules transformed)
- `npx vitest run src/services/dashboardService.test.ts src/pages/admin/MonthlyClosing.test.tsx src/pages/admin/TutupBuku.test.tsx`: ✅ **3/3 files, 27/27 tests passed** (`dashboardService.test.ts` 6, `MonthlyClosing.test.tsx` 8, `TutupBuku.test.tsx` 13)
- `npx wrangler d1 migrations list siskop-db --local`: ✅ All migrations `0001..0005` applied cleanly (`No migrations to apply!`)
- Empirical 4-Scenario E2E on `npx wrangler pages dev dist --ip 127.0.0.1 --port 8788` + isolated local D1 (`0001..0005`): ✅ **Passed (exit code 0)**:
  - Unauthenticated `GET /api/dashboard` -> `401 Unauthorized`
  - Admin setup/session (`admin@siskop.local`) -> `201 Created` (`siskop_session` cookie)
  - **Scenario 1 (`GET /api/dashboard?year=2026&month=2`)**: `200 OK` (`activeMembersCount: 1`, `cashVaultBalance: 5190000`, `savingsBreakdown.totalAll: 5000000`, 12-month `monthlyMutationChart`)
  - **Scenario 2 (`GET /api/reports/financial?startDate=2026-01-01&endDate=2026-04-30`)**: `200 OK` (`openingBalance: 5000000` isolating `SALDO_AWAL_SIMPANAN`, `totalCashIn: 200000`, `totalCashOut: 10000`, `closingBalance: 5190000`, `shu: { grossSales: 150000, cogs: 120000, grossProfit: 30000, opex: 10000, estimatedShu: 20000 }`, `balanceSheet.isBalanced: true`)
  - **Scenario 3 (Sequential Monthly Closing & Cascade Refresh)**:
    - Negative test `POST /api/monthly-closing/save` (`month: 2` before `month: 1`) -> `400 Bad Request`
    - Save Jan 2026 (`BA-E2E/2026/01`) -> `200 OK`, `closing_cash_balance: 5140000`, `audit_logs` count `0 -> 0` (zero growth)
    - Preview & Save Feb 2026 (`BA-E2E/2026/02`, `evaluationNotes: 'Notulensi Feb Utuh'`) -> `200 OK`, `rollForwardSource: { mode: 'roll_forward', periodMonth: 1 }`, `feb.opening_cash_balance === jan.closing_cash_balance === 5140000`
    - Cascade Refresh (insert `+250000` Jan mutation, re-save Jan `BA-E2E/2026/01-REV`) -> `200 OK`, `cascadedMonths: [2]`, Jan `closing_cash_balance: 5390000 === Feb opening_cash_balance`, Feb `minutes_number: 'BA-E2E/2026/02'` & `evaluation_notes: 'Notulensi Feb Utuh'` preserved
  - **Scenario 4 (`GET /api/year-end/preview?year=2026`)**: `200 OK` (`fiscalYear: 2026`, `netShuAmount: 20000`, 7 AD/ART allocation fields present, `memberRows.length: 1`, `memberSnapshotSource.source: 'monthly_member_summaries'`)
  - **Cleanup**: Isolated temp D1 store & SQL fixtures removed, `wrangler pages dev` stopped, port `8788` verified free.

## Remaining `supabaseClient` Inventory for Phase 5 Cutover (`104` files total)

### Production Files (`43` files — do NOT remove `src/lib/supabaseClient.ts` until migrated)
- **Lib (1):** `src/lib/supabaseClient.ts`
- **Pages (9):** `src/pages/admin/ApprovalPinjaman.tsx`, `src/pages/admin/BukuBesarBelanja.tsx`, `src/pages/admin/ComplianceMatrix.tsx`, `src/pages/admin/InputReturPembelian.tsx`, `src/pages/admin/ManajemenReturPembelian.tsx`, `src/pages/admin/RekeningKoranSimpanan.tsx`, `src/pages/admin/StockOpnameAudit.tsx`, `src/pages/admin/penarikan-simpanan/BulkLebaranTab.tsx`, `src/pages/admin/penarikan-simpanan/index.tsx`
- **Components (7):** `src/components/compliance/SavingsLedgerMatrixModal.tsx`, `src/components/loans/LoanDetailModal.tsx`, `src/components/members/MemberLedgerModal.tsx`, `src/components/members/MemberMigrationDetailModal.tsx`, `src/components/members/VoluntaryWithdrawalModal.tsx`, `src/components/pos/BayarBonModal.tsx`, `src/components/pos/StoreCreditScheduleModal.tsx`
- **Services (22):** `src/services/batchUpdateService.ts`, `src/services/bulkWithdrawalService.ts`, `src/services/cashFlowAuditService.ts`, `src/services/complianceService.ts`, `src/services/depositManagementService.ts`, `src/services/inventoryMutationService.ts`, `src/services/koperasiService.ts` *(non-Wave-5 functions)*, `src/services/memberExcelService.ts`, `src/services/memberService.ts` *(non-`getAnggota` helpers)*, `src/services/paidOffLoansReportService.ts`, `src/services/posSettingsService.ts`, `src/services/purchaseReturnService.ts`, `src/services/savingsBillingService.ts` *(backing `DashboardSimpanan.tsx`)*, `src/services/savingsMatrixService.ts`, `src/services/savingsRateService.ts`, `src/services/savingsWithdrawalService.ts`, `src/services/setoranService.ts`, `src/services/shoppingSavingsLedgerService.ts`, `src/services/stockOpnameService.ts`, `src/services/systemResetService.ts`, `src/services/voluntarySavingsService.ts`, `src/services/withdrawalReportService.ts`
- **Utils (4):** `src/utils/initialLoansParser.ts`, `src/utils/initialSavingsParser.ts`, `src/utils/receiptGenerator.ts`, `src/utils/savingsMatrixExporter.ts`

### Legacy Supabase-Mocked Test Files (`61` files)
Includes `src/pages/admin/laporan-keuangan/index.test.tsx`, `src/services/monthlyClosingService.test.ts`, `src/services/yearEndClosingService.test.ts`, `src/services/koperasiService.test.ts`, and `57` other domain test suites still importing/mocking `supabaseClient` (to be updated alongside Phase 5 domain cutover).

## Deferred
- Remaining non-Wave-5 production files (`43` files listed above, including `savingsBillingService.ts` used by `DashboardSimpanan.tsx`, `orphanAuditService.ts` / `storeCreditLedgerService.ts` references, and non-Wave-5 helpers in `koperasiService.ts`) plus updating the `61` legacy Supabase-mocked `*.test.ts(x)` files are deferred to Phase 5 cutover.
