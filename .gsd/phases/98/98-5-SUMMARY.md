---
phase: 98
plan: 5
completed_at: 2026-11-30T17:20:00+07:00
duration_minutes: 7
---

# Summary: Plan 98.5 — Panel Rincian Per Anggota, Ekspor Excel (.xlsx) & Integrasi PDF Lampiran pada `/admin/tutup-bulan`

## Results
- 3 tasks completed
- All verifications passed (`npx tsc --noEmit` exit code 0; `npx vitest run src/pages/admin/MonthlyClosing.test.tsx` 6/6 passed; related Phase 98 suites 4 files / 23 tests passed)

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Add Member Breakdown Panel, Excel Export Button & Cascade Reload in MonthlyClosing.tsx | 32a35357 | ✅ |
| 2 | Forward memberSummaries on Both PDF Callers in MonthlyClosing.tsx | 7cc0aeab | ✅ |
| 3 | Create Component & Helper Unit Tests in src/pages/admin/MonthlyClosing.test.tsx | 7e46067e | ✅ |

## Deviations Applied
- **[Rule 3 - Blocking] Router context guard via `useInRouterContext` in `MonthlyClosing.tsx`**: `MonthlyClosing.tsx` previously called `useSearchParams()` directly, which throws during `renderToStaticMarkup(<MonthlyClosing ... />)` outside a Router. Split `MonthlyClosingContent` and `MonthlyClosingWithRouter` guarded by `useInRouterContext()` (matching `LaporanKeuangan`), preserving full `useSearchParams` behavior in `App.tsx` while allowing direct SSR component rendering in unit tests.
- **[Rule 3 - Blocking] Partial `settingsService` mock via `importOriginal` in `MonthlyClosing.test.tsx`**: `monthlyClosingService.ts` imports `loanService.ts`, which imports `getLoanSettings` from `settingsService.ts`. Used `vi.mock('../../services/settingsService', async (importOriginal) => ...)` so all `settingsService` exports remain intact while mocking `getKoperasiProfile`.

## Files Changed
- `src/pages/admin/MonthlyClosing.tsx` — Added `MonthlyClosingProps`, `filterAndSummarizeMemberRows`, `printCurrentMonthlyPdf`, `downloadMonthlyRowPdf`, `Ekspor Excel (.xlsx)` button (`exportMonthlyClosingExcel`), roll-forward badge (`Estafet dari ...`), Section 3 `Rincian Posisi Keuangan per Anggota Akhir Bulan` (NRP/Name search, `ALL`/`ACTIVE`/`RESIGNED` filter, `10/25/50/100` pagination, `Aktif` vs `Keluar / Kliring` badges, `TOTAL SELURUH ANGGOTA` footer), renumbered Sections 4 & 5, full `getMonthlyClosingsByYear` cascade reload after `saveMonthlyClosing`, and `memberSummaries` forwarding on both PDF callers.
- `src/pages/admin/MonthlyClosing.test.tsx` — Added 6 SSR and helper unit tests covering panel rendering, badge/totals accuracy, `filterAndSummarizeMemberRows`, `printCurrentMonthlyPdf`, `downloadMonthlyRowPdf` (archived Phase-98 vs empty/pre-Phase-98 fallback), and bootstrap/empty state.

## Verification
- `npx tsc --noEmit`: ✅ Passed (exit code 0)
- `git grep -n -C 5 "exportMonthlyClosingPdf(" src/pages/admin/MonthlyClosing.tsx`: ✅ Both callers (`printCurrentMonthlyPdf` and `downloadMonthlyRowPdf`) forward `memberSummaries`
- `npx vitest run src/pages/admin/MonthlyClosing.test.tsx`: ✅ Passed (6/6 tests)
- `npx vitest run src/pages/admin/MonthlyClosing.test.tsx src/services/monthlyClosingService.test.ts src/utils/monthlyClosingPdfExporter.test.ts src/utils/monthlyClosingExcelExporter.test.ts`: ✅ Passed (4 test files, 23/23 tests)
