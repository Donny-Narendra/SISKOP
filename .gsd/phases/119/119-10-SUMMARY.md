---
phase: 119
plan: 10
completed_at: 2026-12-14T17:25:00+07:00
duration_minutes: 8
---

# Summary: Plan 119.10 — Monthly Closing Frontend & Excel/PDF Exporters (`/admin/tutup-bulan`)

## Results
- `3/3` tasks completed and committed atomically (`6a54c2d9`, `bcaff5f7`, `2187cc69`)
- Expanded `src/services/monthlyClosingService.ts` for `'RESIGNED_DEBT'`, `closingSisaKliring` / `closing_sisa_kliring`, `totalSisaKliringReceivable`, and `shuAccruedPayable` / `shu_accrued_payable`, including `computeMonthlyBalanceSheet` liabilities accounting (`totalLiabilities = totalSavingsBalance + unpaidSupplierDebt + shuAccruedPayable`) and shared display helpers (`formatMonthlyMemberStatusLabel`, `resolveEffectiveClosingLoan`, `resolveDisplayLoanTypes`)
- Updated `src/pages/admin/MonthlyClosing.tsx` with 3-status filter (`ALL` / `ACTIVE` / `RESIGNED_DEBT` / `RESIGNED`), distinct status badges (`"Aktif"`, `"Keluar — Sisa Kliring"`, `"Keluar (Kliring)"`), `Sisa Kliring: Rp ...` breakdown badge in Tabel 3B, and `Titipan SHU Belum Diambil` in Neraca Passiva keeping `Aktiva = Passiva` balanced (`Rp 0` variance)
- Updated `src/utils/monthlyClosingExcelExporter.ts` and `src/utils/monthlyClosingPdfExporter.ts` (including Berita Acara Neraca, Lampiran Halaman 2+, and F4 Landscape 3A/3B) to match the 3-status labels, `Sisa Kliring` breakdown, and `Titipan SHU Belum Diambil`
- `0` native browser dialogs (`alert`/`confirm`/`prompt`) and `0` `window.print()` calls across all touched files

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Update `monthlyClosingService.ts` for 3 statuses, `closingSisaKliring`, and `shuAccruedPayable` | `6a54c2d9` | ✅ |
| 2 | Update `MonthlyClosing.tsx` for 3-status filter, Tabel 3B `SISA_KLIRING` badge, and Neraca `Titipan SHU` | `bcaff5f7` | ✅ |
| 3 | Update `monthlyClosingExcelExporter.ts` and `monthlyClosingPdfExporter.ts` for 3 statuses and `SISA_KLIRING` / `Titipan SHU` | `2187cc69` | ✅ |

## Deviations Applied
- **[Rule 1 - Test Compatibility & Coverage] Updated existing Excel status assertion & added Phase 119 unit tests across touched Monthly Closing suites**: Updated `src/utils/monthlyClosingExcelExporter.test.ts` line 505 from legacy `'Keluar / Kliring'` to `'Keluar (Kliring)'` per Plan Task 3, and added unit test coverage for `RESIGNED_DEBT`, `closingSisaKliring`, `Sisa Kliring` breakdown, and `Titipan SHU Belum Diambil` (`shuAccruedPayable`) in `src/services/monthlyClosingService.test.ts`, `src/pages/admin/MonthlyClosing.test.tsx`, `src/utils/monthlyClosingExcelExporter.test.ts`, and `src/utils/monthlyClosingPdfExporter.test.ts`.
- **[Housekeeping] Restored test-generated PDF & build artifacts**: Restored `Lampiran-Simpanan-Anggota-2026-06.pdf`, `Lampiran-Kewajiban-Anggota-2026-06.pdf`, and `dist/index.html` after running Vitest/build checks so the git diff stays strictly scoped.

## Files Changed
- `src/services/monthlyClosingService.ts` — Expanded `MonthlyMemberSummaryStatus` (`'ACTIVE' | 'RESIGNED' | 'RESIGNED_DEBT'`), added `closingSisaKliring`, `totalSisaKliringReceivable`, `shuAccruedPayable`, updated `normalizeMemberSummaryStatus`, `computeMonthlyBalanceSheet`, `mapMonthlyClosingRow`, `mapMonthlyMemberSummaryRow`, `toMonthlyMemberSummaryRow`, `buildSnapshotFromClosingRecord`, and exported shared display helpers (`formatMonthlyMemberStatusLabel`, `resolveEffectiveClosingLoan`, `resolveDisplayLoanTypes`).
- `src/services/monthlyClosingService.test.ts` — Added unit test for `RESIGNED_DEBT` status normalization, `closingSisaKliring` mapping, `shuAccruedPayable` balance sheet reconciliation, and archived snapshot reconstruction.
- `src/pages/admin/MonthlyClosing.tsx` — Expanded `MemberBreakdownStatusFilter` with `RESIGNED_DEBT`, added `Keluar — Sisa Kliring` option/badges, rendered `Sisa Kliring: Rp ...` in Tabel 3B, surfaced `totalSisaKliringReceivable` note under Aktiva loans, and rendered `Titipan SHU Belum Diambil` in Neraca Passiva.
- `src/pages/admin/MonthlyClosing.test.tsx` — Added render/filter test for 3-status filter & badges, Tabel 3A exclusion + Tabel 3B `Sisa Kliring: Rp 750.000`, and Neraca Passiva `Titipan SHU Belum Diambil`.
- `src/utils/monthlyClosingExcelExporter.ts` — Mapped 3-status labels (`'Aktif'`, `'Keluar — Sisa Kliring'`, `'Keluar (Kliring)'`), rendered `Sisa Kliring` in Sheet 3 col K, and added `Titipan SHU Belum Diambil` to Sheet 1 Neraca Passiva.
- `src/utils/monthlyClosingExcelExporter.test.ts` — Updated `'Keluar / Kliring'` expectation to `'Keluar (Kliring)'` and added Sheet 1/3 verification for `RESIGNED_DEBT`, `Sisa Kliring`, and `Titipan SHU Belum Diambil`.
- `src/utils/monthlyClosingPdfExporter.ts` — Mapped 3-status labels (`'Aktif'`, `'Keluar — Sisa Kliring'`, `'Keluar'`) across Berita Acara Lampiran Halaman 2+ and Landscape 3A/3B, included `Sisa Kliring` breakdown in Lampiran Halaman 2+ & 3B, and rendered `Titipan SHU Belum Diambil` in Neraca Passiva.
- `src/utils/monthlyClosingPdfExporter.test.ts` — Added PDF assertions covering `RESIGNED_DEBT`, `Sisa Kliring`, and `Titipan SHU Belum Diambil` across Berita Acara & Landscape 3A/3B.

## Verification
- `npx tsc --noEmit`: ✅ Passed (exit code `0`)
- `npx vitest run src/services/monthlyClosingService.test.ts src/pages/admin/MonthlyClosing.test.tsx src/utils/monthlyClosingExcelExporter.test.ts src/utils/monthlyClosingPdfExporter.test.ts`: ✅ Passed (`4` files, `32/32` tests passed)
- `npm run build`: ✅ Passed (`2319` modules transformed in `1.46s`; `dist/index.html` restored afterwards)
- Native dialog & print scan (`Select-String ... "\b(alert|confirm|prompt)\s*\(|window\.print\s*\("` across all 4 production files): ✅ Passed (`0` matches)

## Deferred
- Live browser screenshot verification of `/admin/tutup-bulan` against local D1 seeded data is covered under Wave 6 live E2E execution (`119-14-PLAN.md`).
