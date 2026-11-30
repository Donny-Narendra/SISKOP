---
phase: 98
plan: 7
completed_at: 2026-11-30T17:18:15+07:00
duration_minutes: 5
---

# Summary: Plan 98.7 — Integrasi Snapshot `monthly_member_summaries` & Lampiran PDF di `/admin/tutup-buku`

## Results
- 3 tasks completed
- All Plan 98.7 and Phase 98 Wave 2/3/4 verification suites, `npx tsc --noEmit`, and `npm run build` passed (exit code 0)

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Source Member Jasa Modal & Jasa Usaha from Latest Approved `monthly_member_summaries` in `yearEndClosingService.ts` | `2497ad66` | ✅ |
| 2 | Show Snapshot Source Badge & Forward `memberSummaries` in `TutupBuku.tsx` PDF Archive Export | `d5a8f08c` | ✅ |
| 3 | Add Regression Tests & Run Full Phase 98 Verification Suite | `086a379a` | ✅ |

## Deviations Applied
None — executed as planned.

## Files Changed
- `src/services/yearEndClosingService.ts` — Extended `YearEndClosingPreview` with optional `memberSnapshotSource` metadata (`'monthly_member_summaries' | 'live_recalculation'`), updated `computeYearEndPreview` to prefer December (or highest approved month) `monthly_member_summaries` for active members (`closing_savings_total` for Jasa Modal, `ytd_shopping + ytd_loan_margin` for Jasa Usaha, excluding `RESIGNED`), with seamless fallback to live calculation.
- `src/pages/admin/TutupBuku.tsx` — Extracted and exported `exportMonthlyArchiveRowPdf` using `getMonthlyMemberSummaries`, `toMonthlyMemberSummaryRow`, and `buildSnapshotFromClosingRecord` (with legacy/empty fallback to `calculateMonthlySnapshot`) so `handleDownloadMonthlyArchivePdf` passes `memberSummaries` to `exportMonthlyClosingPdf` for Page 2+ landscape appendix; added `data-testid="shu-member-snapshot-badge"` displaying Final (December), Partial (`M < 12`), or Live calculation basis.
- `src/services/yearEndClosingService.test.ts` — Added regression tests for December vs partial-month snapshot priority, `RESIGNED` member exclusion, `closing_savings_total` + `ytd_shopping + ytd_loan_margin` mapping, and `live_recalculation` fallback metadata.
- `src/pages/admin/TutupBuku.test.tsx` — Added SSR tests for `shu-member-snapshot-badge` (Final, Partial, Live) and unit tests for `exportMonthlyArchiveRowPdf` covering both Phase 98 archived rows and legacy/empty snapshot fallback.

## Verification
- `npx vitest run src/services/yearEndClosingService.test.ts src/pages/admin/TutupBuku.test.tsx src/utils/yearEndClosingPdf.test.ts`: ✅ Passed (3 files, 23/23 tests)
- `npx vitest run src/services/monthlyClosingService.test.ts src/utils/monthlyClosingPdfExporter.test.ts src/utils/monthlyClosingExcelExporter.test.ts src/pages/admin/laporan-keuangan/index.test.tsx`: ✅ Passed (4 files, 90/90 tests)
- `npx tsc --noEmit`: ✅ Passed (exit code 0)
- `npm run build`: ✅ Passed (`vite build`, 2334 modules transformed, exit code 0)

## Deferred
- Full-repo `npx vitest run` executed 113 files (1740 tests): 108 files / 1728 tests passed, and 5 unrelated pre-existing test files outside Phase 98 scope failed (`src/services/memberService.test.ts`, `src/services/productExcelService.test.ts`, `src/services/savingsMatrixService.lebaran.test.ts`, `src/components/auth/LoginForm.test.tsx`, `src/pages/admin/ManajemenAnggota.test.tsx`). Left untouched to strictly stay within Plan 98.7 scope.
