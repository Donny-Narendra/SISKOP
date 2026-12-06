---
phase: 105
plan: 18
completed_at: 2026-12-06T18:46:46Z
duration_minutes: 6
---

# Summary: Plan 105.18 — Clean Stale Supabase Mocks in Audit, Closing, Salary & User Tests

## Results
- 2 tasks completed atomically (`2` task commits)
- All 8 test files migrated to `apiFetch` mocks with zero `supabaseClient` / `supabase` references remaining
- All verifications passed (`104/104` tests across all 8 suites, `npx tsc --noEmit` exit code `0`)

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Update `auditService`, `cashFlowService`, `failedDebitService`, and `orphanAuditService` tests | `ae3249d3` | ✅ |
| 2 | Update `monthlyClosingService`, `yearEndClosingService`, `salaryImportService`, and `userService` tests | `79a1d654` | ✅ |

## Deviations Applied
None — executed as planned.

## Files Changed
- `src/services/auditService.test.ts` - Removed `supabaseClient` mock; added `apiFetch` mocks covering `insertAuditLog` stub, `isAuditLoggingEnabled` cache/fallback, `fetchAllAuditLogsForExport` (>1000 rows & JSON parsing), `toggleAuditLogging`, `clearAllAuditLogs` confirmation phrase check, and `getAuditLogsOverview` (`7` tests).
- `src/services/cashFlowService.test.ts` - Removed `supabaseClient` mock; added `apiFetch` mocks for `/api/cash-flow` and `/api/cash-flow/:id` CRUD, `resetFinancialTransactions`, and `syncOpeningSavingsBalanceToCashFlow` while preserving all pure `isOpeningDepositTransaction` edge cases (`9` tests).
- `src/services/failedDebitService.test.ts` - Removed `supabaseClient` in-memory mock; added `apiFetch` mocks for `/api/failed-debits` and `/api/failed-debits/payments` including client-side validations, multi-period allocations, chronological history sorting, export enrichment, batch import progress, and `computeFailedDebitSummary` / `resolveFailedDebitEffectivePeriod` helpers (`9` tests).
- `src/services/orphanAuditService.test.ts` - Replaced `supabaseClient` mock with `apiFetch` mocks for `/api/audit-orphan/scan` and `/api/audit-orphan/sync` (`delete_orphans`, `sync_installments`, `cleanup_saldo_awal`, `cleanup_topup`) while keeping all `analyzeOrphanRecords` and `buildOrphanScanSummary` pure logic tests intact (`18` tests).
- `src/services/monthlyClosingService.test.ts` - Removed `supabaseClient` mock; added `apiFetch` mocks for `/api/monthly-closing`, `/api/monthly-closing/preview`, and `/api/monthly-closing/save` alongside pure `computeMonthlyBalanceSheet`, `buildSnapshotFromClosingRecord`, `mapMonthlyMemberSummaryRow`, `toMonthlyMemberSummaryRow`, `getMonthNameId`, and `isOpeningCashFlowCategory` tests (`9` tests).
- `src/services/yearEndClosingService.test.ts` - Replaced `supabaseClient` mock with `apiFetch` mocks for `/api/year-end`, `/api/year-end/preview`, and `/api/year-end/close` (including RAT settings, history, liquidity breakdown, and prior-year adjustments) while keeping all pure AD/ART RAT validation, SHU allocation, and liquidity tests intact (`15` tests).
- `src/services/salaryImportService.test.ts` - Replaced `supabaseClient` mock with `apiFetch` mocks for `/api/members`, `/api/members?status=aktif`, and `/api/members/batch` (`update_salary`) while keeping all ExcelJS workbook building, template parsing (4/5/6-column & header aliases), NRP normalization, `cleanNumber`, `resolveMemberSalary`, and chunked progress tests intact (`22` tests).
- `src/services/userService.test.ts` - Removed `supabaseClient` mock; added `apiFetch` mocks for `/api/manage-users` (GET/POST/PUT/DELETE, `deactivateUser` + opname handover, `reactivateUser`, `resetPassword` min-length validation, `getPengelolaWithEmails`, and `getUserActivitySummaryMap`) (`15` tests).

## Verification
- `npx vitest run src/services/auditService.test.ts src/services/cashFlowService.test.ts src/services/failedDebitService.test.ts src/services/orphanAuditService.test.ts`: ✅ Passed (`4` files, `43/43` tests)
- `npx vitest run src/services/monthlyClosingService.test.ts src/services/yearEndClosingService.test.ts src/services/salaryImportService.test.ts src/services/userService.test.ts`: ✅ Passed (`4` files, `61/61` tests)
- `npx vitest run` across all `8` test files combined: ✅ Passed (`8` files, `104/104` tests)
- `npx tsc --noEmit`: ✅ Passed (exit code `0`)
- Legacy `supabase` reference scan (`Select-String` across all `8` test files): ✅ `0` matches

## Deferred
- None.
