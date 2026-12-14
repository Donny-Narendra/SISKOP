---
phase: 119
plan: 12
completed_at: 2026-12-14T17:39:11+07:00
duration_minutes: 8
---

# Summary: Plan 119.12 — Year-End RAT Frontend & Exporters (`/admin/tutup-buku`)

## Results
- `3/3` tasks completed and committed atomically (`3eebd911`, `495fc1f9`, `7c1f1b33`)
- Updated `src/services/yearEndClosingService.ts` with Phase 119 ex-member SHU types (`MemberShuPreviewRow`, `FiscalYearClosingRecord`, `YearEndClosingPreview`, `ExecuteYearEndClosingOptions` with `exMemberUnclaimedShuMode`), `claimAccruedExMemberShu()` posting `{ action: 'claim_accrued_shu', fiscal_year, member_id, claim_date }` to `/api/year-end` with `invalidateMasterCache('anggota')`, and ex-member-aware `recalculatePreviewWithSettings()`
- Updated `src/pages/admin/TutupBuku.tsx` with the updated section heading `"Rincian Pembagian SHU Anggota (Aktif & Eks-Anggota Tahun Berjalan)"`, ex-member count/filter pills (`ALL` / `ACTIVE` / `EX_MEMBER`), `"Keluar [Bulan] — Hak SHU Disisihkan"` & `"Sisa Kliring: Rp ..."` badges, `Potong Sisa Kliring` & `Sisa Utang Setelah SHU` column values, **Mode Sisa SHU Eks-Anggota** selector (`CASH_PAYOUT` vs `ACCRUED_PAYABLE`), `"Titipan SHU Belum Diambil"` badge + `"Serahkan Tunai"` action via `useFeedback().showConfirm(...)`, and `prunedLoansCandidateCount` / `prunedLoansCount` summary in workspace & confirmation modal
- Updated `src/utils/yearEndClosingPdfExporter.ts` and `src/utils/shuDistributionExporter.ts` to include ex-member SHU allocation summary, total `Potong Sisa Kliring`, `Titipan SHU Belum Diambil (Passiva)`, pruned archived loans count, `Status Keanggotaan` (`Aktif` / `Keluar [Bulan] — Hak SHU Disisihkan` / `Keluar — Sisa Kliring`), and `Status Penyerahan` (`Lunas` / `Titipan SHU Belum Diambil` / `Kompensasi Utang`) while preserving full backward compatibility when optional ex-member fields are absent
- `0` native browser dialogs (`alert`/`confirm`/`prompt`) across all touched files

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Update `yearEndClosingService.ts` for ex-member SHU, `SISA_KLIRING` offset, Titipan SHU, and loan pruning | `3eebd911` | ✅ |
| 2 | Update `TutupBuku.tsx` UI for ex-member SHU badges, `SISA_KLIRING` offset, Titipan SHU, and loan pruning summary | `495fc1f9` | ✅ |
| 3 | Update `yearEndClosingPdfExporter.ts` and `shuDistributionExporter.ts` for ex-member SHU & Titipan SHU | `7c1f1b33` | ✅ |

## Deviations Applied
- **[Rule 1 - Bug] Preserved ex-member metadata & `SISA_KLIRING` / `ACCRUED_PAYABLE` parity in `recalculatePreviewWithSettings`**: `recalculatePreviewWithSettings` previously passed stripped contribution inputs through `distributeMemberShuRows`, which would discard `memberStatus`, `isExMember`, `settlementId`, `settlementDate`, and `activeSisaKliring` during live UI recalculation. Updated `recalculatePreviewWithSettings` (with optional `{ exMemberUnclaimedShuMode }`) to preserve ex-member metadata, recalculate `sisaKliringDeduction`, `remainingSisaKliringAfterShu`, `netShuPayable`, `exMemberPayoutMode`, `shuAccruedPayable`, and exclude ex-members from `postShuMemberSavings` when `payout_method === 'CREDIT_SAVINGS'`.
- **[Rule 1 - API Alignment & Test Coverage] Used `useFeedback().showConfirm()` & added Phase 119 Vitest coverage**: Aligned `"Serahkan Tunai"` confirmation with `FeedbackContext`'s `showConfirm()` method (zero native dialogs), added unit/SSR tests in `src/services/yearEndClosingService.test.ts`, `src/pages/admin/TutupBuku.test.tsx`, `src/utils/yearEndClosingPdf.test.ts`, and `src/utils/shuDistributionExporter.test.ts`, and restored `dist/index.html` modified by `npm run build`.

## Files Changed
- `src/services/yearEndClosingService.ts` — Added ex-member SHU fields, `shu_accrued_payable`, `totalSisaKliringOffset`, `prunedLoansCandidateCount`, `prunedLoansCount`, `exMemberUnclaimedShuMode`, `claimAccruedExMemberShu()`, cache invalidation in `executeYearEndClosing()`, and ex-member-aware `recalculatePreviewWithSettings()`.
- `src/services/yearEndClosingService.test.ts` — Added Vitest tests for `recalculatePreviewWithSettings()` with `RESIGNED_DEBT` / `SISA_KLIRING` / `ACCRUED_PAYABLE` vs `CASH_PAYOUT` and `claimAccruedExMemberShu()`.
- `src/pages/admin/TutupBuku.tsx` — Added Phase 119 RAT UI for ex-member badges/filters, `SISA_KLIRING` auto-offset column/cards, Mode Sisa SHU Eks-Anggota selector, `Titipan SHU Belum Diambil` + `"Serahkan Tunai"` claim flow, confirmation modal details, and `prunedLoansCandidateCount` / `prunedLoansCount` display.
- `src/pages/admin/TutupBuku.test.tsx` — Added SSR tests for ex-member badges, `SISA_KLIRING` offset, `ACCRUED_PAYABLE` configuration/confirmation modal, loan pruning count, and `"Serahkan Tunai"` claim button.
- `src/utils/yearEndClosingPdfExporter.ts` — Added ex-member SHU allocation summary, `Total Potong Sisa Kliring`, `Titipan SHU Belum Diambil (Passiva)`, pruned archived loans count, and conditional Lampiran II status/kliring columns to Berita Acara RAT PDF.
- `src/utils/yearEndClosingPdf.test.ts` — Added test asserting Berita Acara RAT PDF renders ex-member allocation, `Total Potong Sisa Kliring`, `Titipan SHU Belum Diambil`, and pruned loans count.
- `src/utils/shuDistributionExporter.ts` — Added conditional `Status Keanggotaan`, `Potong Sisa Kliring`, and `Status Penyerahan` columns plus Satker recap totals in both Excel and PDF exports without altering output structure when ex-member fields are absent.
- `src/utils/shuDistributionExporter.test.ts` — Added test verifying Excel & PDF exports with mixed active, `RESIGNED` (`ACCRUED_PAYABLE`), and `RESIGNED_DEBT` (`OFFSET_TO_DEBT`) rows.

## Verification
- `npx tsc --noEmit`: ✅ Passed (exit code `0`)
- `npx vitest run src/services/yearEndClosingService.test.ts src/pages/admin/TutupBuku.test.tsx src/utils/yearEndClosingPdf.test.ts src/utils/shuDistributionExporter.test.ts`: ✅ Passed (`4` files, `41/41` tests passed)
- `npm run build`: ✅ Passed (`2319` modules transformed in `1.46s`; `dist/index.html` restored afterwards)
- Native browser dialog scan (`Select-String -Path "src/services/yearEndClosingService.ts","src/pages/admin/TutupBuku.tsx","src/utils/yearEndClosingPdfExporter.ts","src/utils/shuDistributionExporter.ts" -Pattern "\b(alert|confirm|prompt)\s*\("`): ✅ Passed (`0` matches)

## Deferred
- Live browser screenshot verification of `/admin/tutup-buku` against local D1 seeded data is covered under Wave 6 live E2E execution (`119-14-PLAN.md`).
