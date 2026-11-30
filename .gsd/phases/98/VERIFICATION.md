---
phase: 98
verified: 2026-11-30T17:25:00+07:00
status: passed
score: 17/17 must-haves verified
is_re_verification: false
---

# Phase 98 Verification: Implementasi Tutup Bulan Berjenjang (Roll-Forward Monthly Closing & Per-Member Snapshot) serta Lampiran Daftar Anggota pada PDF Berita Acara Bulanan

## Command & Empirical Validation Summary

| Check | Scope | Result | Exit Code |
|---|---|---|---|
| Affected Vitest suite (prompt command) | 7 test files (`monthlyClosingService.test.ts`, `monthlyClosingPdfExporter.test.ts`, `monthlyClosingExcelExporter.test.ts`, `MonthlyClosing.test.tsx`, `laporan-keuangan/index.test.tsx`, `yearEndClosingService.test.ts`, `TutupBuku.test.tsx`) | **7 passed (7), 116 passed (116)** in 1.62s | `0` |
| Extended affected Vitest check (+ `yearEndClosingPdf.test.ts`) | 8 test files | **8 passed (8), 119 passed (119)** in 2.42s | `0` |
| `npx tsc --noEmit` | Full TypeScript project | **0 errors** (clean output) | `0` |
| `npm run build` | Vite production bundle (`vite v8.3.1`) | **2,335 modules transformed**, built in 1.91s | `0` |
| SQL migration structural assertions (`node -e`) | `supabase/migrations/20261130_create_monthly_member_summaries.sql` | **SQL checks passed (17 assertions)** | `0` |
| Full repo `npx vitest run` (context check) | All 114 test files (1,746 tests) | 109 files passed (1,734 tests), 5 unrelated pre-existing files failed (12 tests) — see notes below | `1` |

> Note on full `npx vitest run`: The 5 failing files (`src/services/memberService.test.ts`, `src/services/productExcelService.test.ts`, `src/services/savingsMatrixService.lebaran.test.ts`, `src/components/auth/LoginForm.test.tsx`, `src/pages/admin/ManajemenAnggota.test.tsx`) are pre-existing/unrelated to Phase 98 (`git diff --stat 1ca47a60..HEAD` confirms none of those files or their tested modules were modified in Phase 98).

---

## Must-Haves

### Truths

| # | Truth / Must-Have | Status | Empirical Evidence |
|---|---|---|---|
| 1 | `public.monthly_member_summaries` table has `UNIQUE (fiscal_year, period_month, member_id)`, FK `ON DELETE CASCADE`, 4 explicit indexes, idempotent `updated_at` trigger, staff/admin RLS, grants, and `NOTIFY pgrst, 'reload schema'`. | ✓ VERIFIED | Inspected `supabase/migrations/20261130_create_monthly_member_summaries.sql` (L16–124): `UNIQUE (fiscal_year, period_month, member_id)` (L74), FKs on `monthly_closing_id` & `member_id` with `ON DELETE CASCADE` (L18, L21), indexes `idx_mms_year_month`, `idx_mms_member_year_month`, `idx_mms_closing_id`, `idx_mms_year_month_status` (L78–88), `set_monthly_member_summaries_updated_at()` + `DROP/CREATE TRIGGER` (L91–106), RLS using `(SELECT public.is_active_staff())` & `(SELECT public.is_admin())` (L109–120), `GRANT ALL ... TO authenticated, service_role` (L122), `NOTIFY pgrst, 'reload schema'` (L124). `node -e` SQL assertion check passed 17/17 assertions. |
| 2 | `public.monthly_closings` adds 6 YTD & opname columns (`monthly_opname_impact`, `ytd_revenue`, `ytd_cogs`, `ytd_financing_margin`, `ytd_opname_impact`, `ytd_opex`) idempotently. | ✓ VERIFIED | Inspected `supabase/migrations/20261130_create_monthly_member_summaries.sql` (L7–13): `ALTER TABLE public.monthly_closings ADD COLUMN IF NOT EXISTS ...` for all 6 columns with `numeric NOT NULL DEFAULT 0`. |
| 3 | TypeScript contracts (`MonthlyMemberSummaryStatus`, `MonthlyMemberSummaryRow`, `MonthlyMemberSummaryRecord`, `MonthlyClosingSnapshot`, `MonthlyClosingRecord`) and mappers are exported and backward-compatible with existing fixtures. | ✓ VERIFIED | Inspected `src/services/monthlyClosingService.ts` (L17–173, L256–446). Optional YTD/opname fields on `MonthlyClosingRecord` (L157, L160–164) and optional `memberSummaries`/`rollForwardSource` on `MonthlyClosingSnapshot` (L128–133). `npx tsc --noEmit` exits 0; `yearEndClosingPdf.test.ts` (3/3) and `TutupBuku.test.tsx` (8/8) pass. |
| 4 | `calculateMonthlySnapshot` performs `M-1 -> M` roll-forward, cross-year `Dec Y-1 -> Jan Y` carry-forward with YTD reset to Month 1, legacy zeroed-YTD fallback, and pre-archive bootstrap. | ✓ VERIFIED | Inspected `src/services/monthlyClosingService.ts` (L632–833, L1409–1603, L1850–1925): `prevPeriod` resolves `month === 1 ? { year: year - 1, month: 12 } : { year, month: month - 1 }`; `isLegacyZeroedYtdArchive` guards legacy records; Jan resets aggregate & member `ytd_*` to Month 1. Verified by `monthlyClosingService.test.ts` (9/9 passing, L690–984). |
| 5 | `RESIGNED` members cleared in month `M` are recorded with synthesized clearance outflows (`closing_savings_total = 0`, `closing_loan = 0`, `closing_store_credit = 0`), future-dated resignations stay `ACTIVE` in `M`, and cleared members are omitted in `M+1`. | ✓ VERIFIED | Inspected `src/services/monthlyClosingService.ts` (L1150–1230, L1344–1370, L1447–1452, L1550–1555, L1576–1585). Verified by `monthlyClosingService.test.ts` (L986–1146: `m-keluar` synthesized to 0 in Nov, `m-future` remains `ACTIVE` in Nov, `m-keluar` omitted in Dec). |
| 6 | Loan balance reconciliation includes `TOPUP_COMPENSATION`, `SALDO_AWAL_MIGRASI`, clearance repayments, and historical `paid_off` loans (`opening_loan + new_loan - paid_loan == closing_loan`, `SUM(closing_loan) === totalLoanReceivable`), while SHU margin excludes `SALDO_AWAL` and `TOPUP_COMPENSATION`. | ✓ VERIFIED | Inspected `src/services/monthlyClosingService.ts` (L1001–1007, L1233–1242, L1465–1560, L1659). Verified by `monthlyClosingService.test.ts` (L1148–1328: asserts `opening (2,650k) + new (1,500k) - paid (1,050k) === 3,100k === totalLoanReceivable`, `monthlyFinancingMargin === 15,000` excluding 80k `TOPUP_COMPENSATION`). |
| 7 | Cross-month `store_credit_payments` resolve `sale_id -> sales.member_id` via chunked lookup (`fetchInChunks(..., 250)`). | ✓ VERIFIED | Inspected `src/services/monthlyClosingService.ts` (L1038–1077) using `fetchInChunks('sales', 'id, member_id', 'id', missingSaleIds, 250)`. Verified by `monthlyClosingService.test.ts` (L1280–1328). |
| 8 | `saveMonthlyClosing` validates sequential month approval with exact message, batch-upserts `monthly_member_summaries` in chunk-250 batches with stale cleanup, runs Soft Archive Cascade Refresh `M+1..12` preserving each month's minutes metadata, and writes ZERO entries to `public.audit_logs`. | ✓ VERIFIED | Inspected `src/services/monthlyClosingService.ts` (L1934–2205): exact error ``Harap sahkan Rekap Akhir Bulan ${getMonthNameId(snapshot.periodMonth - 1)} terlebih dahulu agar estafet saldo awal berurutan.`` (L1950); `CHUNK_SIZE = 250` (L2092); cascade refresh passes target archive's `minutes_number`, `meeting_date`, `attendees`, `evaluation_notes` with `{ skipCascade: true }` (L2180–2202); `Select-String` confirms zero `auditService`/`insertAuditLog`/`.from('audit_logs')` calls in `monthlyClosingService.ts`. Verified by `monthlyClosingService.test.ts` (L563–673, L1330–1618). |
| 9 | PDF Page 1 stays Portrait A4 intact; Page 2+ uses Landscape A4 (`doc.addPage('a4', 'landscape')`) with 11 columns, `showHead: 'everyPage'`, `showFoot: 'lastPage'`, and bold `TOTAL` row matching Page 1 aggregates. | ✓ VERIFIED | Inspected `src/utils/monthlyClosingPdfExporter.ts` (L43–422). Verified by `monthlyClosingPdfExporter.test.ts` (3/3 pass, L261–462): asserts Page 1 Portrait (~210×297mm), Page 2+ Landscape (~297×210mm), 11 headers, header text repeated on every Landscape page stream, `TOTAL` matching `snapshot` totals on last page only, and empty `[]` safe rendering. |
| 10 | PDF footer `Halaman X dari Y` reads `doc.internal.pageSize.getWidth()` and `getHeight()` dynamically per page inside `setPage(p)` loop. | ✓ VERIFIED | Inspected `src/utils/monthlyClosingPdfExporter.ts` (L425–450). Verified by `monthlyClosingPdfExporter.test.ts` (L362–381: checks `y ≈ 290` on Page 1 and `y ≈ 203 < 210` on Pages 2–3). |
| 11 | `exportMonthlyClosingExcel` dynamically imports `exceljs` and produces a 2-sheet workbook (`Ringkasan Neraca & SHU` and `Rincian Per Anggota`). | ✓ VERIFIED | Inspected `src/utils/monthlyClosingExcelExporter.ts` (L25–26, L600–667). Verified by `monthlyClosingExcelExporter.test.ts` (5/5 pass). |
| 12 | Excel Sheet 2 freezes the 13-column header (`ySplit: 4`), formats currency cells as `'#,##0'`, displays `Aktif` / `Keluar / Kliring`, includes 4 savings buckets + totals + loans + store credit + YTD shopping/margin, and reconciles `TOTAL SELURUH ANGGOTA` 100% with Sheet 1. | ✓ VERIFIED | Inspected `src/utils/monthlyClosingExcelExporter.ts` (L28–42, L426–594). Verified by `monthlyClosingExcelExporter.test.ts` (L296–402). |
| 13 | `/admin/tutup-bulan` renders Section 3 Member Breakdown panel (search NRP/Nama, status filter, pagination `10/25/50/100`, `Aktif`/`Keluar / Kliring` badges, `TOTAL SELURUH ANGGOTA` row matching Section 1), roll-forward badge, and Excel export button. | ✓ VERIFIED | Inspected `src/pages/admin/MonthlyClosing.tsx` (L105–128, L339–357, L496–522, L586–594, L642–651, L941–1189). Verified by `MonthlyClosing.test.tsx` (6/6 pass, L319–405, L490–515). |
| 14 | Both PDF callers in `MonthlyClosing.tsx` (current period `Cetak Berita Acara (PDF)` and 12-month archive `Unduh PDF`) pass `memberSummaries` to `exportMonthlyClosingPdf`, and saving reloads `getMonthlyClosingsByYear` for cascade refresh visibility. | ✓ VERIFIED | Inspected `src/pages/admin/MonthlyClosing.tsx` (L144–217, L471–480, L524–559, L653–661, L1263–1270, L1365–1375). `Select-String` confirmed no other PDF callers in `MonthlyClosing.tsx`. Verified by `MonthlyClosing.test.tsx` (L407–488). |
| 15 | `/admin/laporan-keuangan` (`getCashFlowReport`) uses `M-1` `monthly_closings.closing_cash_balance` when `startDate` is `YYYY-MM-01` (including Jan -> Dec `Y-1`), skips prior live scans, guards against partial mocks without `.eq()`/`.maybeSingle()`, falls back cleanly to `live_scan`, and shows sync badges. | ✓ VERIFIED | Inspected `src/pages/admin/laporan-keuangan/index.tsx` (L71–78, L852–1002, L2941–2950, L3335–3343). Verified by `laporan-keuangan/index.test.tsx` (73/73 pass, L5714–6000 covering M-1 hit, cross-year Jan->Dec, non-day-1 bypass, partial mock fallback, and SSR badges). |
| 16 | `computeYearEndPreview` in `yearEndClosingService.ts` prioritizes December (or highest approved month) `monthly_member_summaries`, filters `ACTIVE` members, maps `closing_savings_total` (Jasa Modal) and `ytd_shopping + ytd_loan_margin` (Jasa Usaha), and falls back cleanly to `live_recalculation`. | ✓ VERIFIED | Inspected `src/services/yearEndClosingService.ts` (L147–152, L1397–1518). Verified by `yearEndClosingService.test.ts` (12/12 pass, L613–830). |
| 17 | `TutupBuku.tsx` shows snapshot source badge (`Final` vs `Parsial` vs `Kalkulasi Live`) and the 3rd PDF caller (`handleDownloadMonthlyArchivePdf` -> `exportMonthlyArchiveRowPdf`) forwards `memberSummaries` to `exportMonthlyClosingPdf`. | ✓ VERIFIED | Inspected `src/pages/admin/TutupBuku.tsx` (L69–110, L332–346, L1564–1590). Verified by `TutupBuku.test.tsx` (8/8 pass, L293–592, including real PDF generation `>= 2` pages). |

### Artifacts

| Path | Exists | Substantive | Wired |
|---|---|---|---|
| `supabase/migrations/20261130_create_monthly_member_summaries.sql` | ✓ | ✓ | ✓ (matches `monthlyClosingService.ts` table/column/conflict definitions) |
| `src/services/monthlyClosingService.ts` | ✓ | ✓ | ✓ (consumed by `MonthlyClosing.tsx`, `laporan-keuangan/index.tsx`, `yearEndClosingService.ts`, `TutupBuku.tsx`, PDF & Excel exporters) |
| `src/utils/monthlyClosingPdfExporter.ts` | ✓ | ✓ | ✓ (all 3 callers in `MonthlyClosing.tsx` & `TutupBuku.tsx` pass `memberSummaries`) |
| `src/utils/monthlyClosingExcelExporter.ts` | ✓ | ✓ | ✓ (wired to `Ekspor Excel (.xlsx)` button in `MonthlyClosing.tsx`) |
| `src/pages/admin/MonthlyClosing.tsx` | ✓ | ✓ | ✓ (routed at `/admin/tutup-bulan` in `src/App.tsx:311-314`) |
| `src/pages/admin/laporan-keuangan/index.tsx` | ✓ | ✓ | ✓ (`getCashFlowReport` & UI sync badges wired) |
| `src/services/yearEndClosingService.ts` | ✓ | ✓ | ✓ (`computeYearEndPreview` wired to `getMonthlyClosingsByYear` & `getMonthlyMemberSummaries`) |
| `src/pages/admin/TutupBuku.tsx` | ✓ | ✓ | ✓ (`shu-member-snapshot-badge` & `exportMonthlyArchiveRowPdf` wired) |

### Key Links

| From | To | Via | Status |
|---|---|---|---|
| `MonthlyClosing.tsx` (`handleSaveMonthlyClosing`) | `monthly_closings` & `monthly_member_summaries` | `saveMonthlyClosing` -> chunk-250 upsert + cascade `M+1..12` + `getMonthlyClosingsByYear` reload | ✓ WIRED |
| `MonthlyClosing.tsx` (`handlePrintCurrentPdf`, `handleDownloadRowPdf`) | `monthlyClosingPdfExporter.ts` | `printCurrentMonthlyPdf` & `downloadMonthlyRowPdf` passing `memberSummaries` | ✓ WIRED |
| `MonthlyClosing.tsx` (`handleExportExcel`) | `monthlyClosingExcelExporter.ts` | `exportMonthlyClosingExcel` with `activeMemberSummaries` | ✓ WIRED |
| `laporan-keuangan/index.tsx` (`getCashFlowReport`) | `monthly_closings` | `fetchApprovedMonthlyClosingForPriorMonth(startDate)` when `YYYY-MM-01` | ✓ WIRED |
| `yearEndClosingService.ts` (`computeYearEndPreview`) | `monthly_member_summaries` | `getMonthlyClosingsByYear` + `getMonthlyMemberSummaries` | ✓ WIRED |
| `TutupBuku.tsx` (`handleDownloadMonthlyArchivePdf`) | `monthlyClosingPdfExporter.ts` | `exportMonthlyArchiveRowPdf` fetching `getMonthlyMemberSummaries` and passing `memberSummaries` | ✓ WIRED |

---

## Anti-Pattern Scan

- `TODO|FIXME|XXX|HACK` across all Phase 98 source files: **0 matches**.
- `audit_logs|insertAuditLog` in `src/services/monthlyClosingService.ts`: **0 code references** (only comment on L1932 stating no writes to `public.audit_logs`).
- `exportMonthlyClosingPdf` callers across `src/`: exactly 3 production callers (`MonthlyClosing.tsx:155`, `MonthlyClosing.tsx:210`, `TutupBuku.tsx:87,103`), all passing `memberSummaries`.

---

## Human Verification Needed

### 1. Execute SQL Migration on Live Supabase Instance
**Test:** Apply `supabase/migrations/20261130_create_monthly_member_summaries.sql` on the target Supabase database and verify `public.monthly_member_summaries` and the 6 new columns on `public.monthly_closings` exist in PostgREST schema cache.
**Expected:** Approval & reload in `/admin/tutup-bulan` persists member snapshots without schema cache errors.
**Why human:** Local verification uses mocked Supabase tables; live Postgres/Supabase execution requires project database access.

### 2. Visual Inspection of Exported PDF & Excel Files
**Test:** On `/admin/tutup-bulan`, click **Cetak Berita Acara (PDF)**, **Unduh PDF** on an archive row, **Ekspor Excel (.xlsx)**, and **Unduh PDF** on `/admin/tutup-buku` monthly archive rows.
**Expected:** PDF Page 1 renders cleanly in Portrait A4, Page 2+ renders cleanly in Landscape A4 with repeating 11-column header, reconciled `TOTAL` row, and `Halaman X dari Y` footer inside page margins; Excel opens cleanly with frozen header on Sheet 2 and matching totals.
**Why human:** Final visual typography/column spacing in PDF viewers and Excel desktop applications requires human eyes.

---

## Verdict

All 17 Phase 98 must-haves are verified with empirical evidence across SQL structure validation, static TypeScript checking (`npx tsc --noEmit`), Vite production build (`npm run build`), unit/SSR regression tests (8 affected Vitest files, 119/119 tests passing), and full source inspection. **Phase 98 PASSED.**
