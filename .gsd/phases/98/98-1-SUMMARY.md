---
phase: 98
plan: 1
completed_at: 2026-11-30T16:53:15+07:00
duration_minutes: 4
---

# Summary: Plan 98.1 — Skema Database `monthly_member_summaries`, Kolom YTD `monthly_closings` & Kontrak Tipe TypeScript

## Results
- 2/2 tasks completed
- All verifications passed (`SQL checks passed`, `npx tsc --noEmit` exit code 0, and `11/11` Vitest tests across 3 test files)

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Create Migration `20261130_create_monthly_member_summaries.sql` with YTD Extensions, Indexes, Trigger & RLS | `45d33672` | ✅ |
| 2 | Add Phase 98 Member Summary & Roll-Forward TypeScript Contracts in `monthlyClosingService.ts` | `a9643fda` | ✅ |

## Deviations Applied
None — executed as planned.

## Files Changed
- `supabase/migrations/20261130_create_monthly_member_summaries.sql` — Menambahkan 6 kolom YTD & dampak opname (`monthly_opname_impact`, `ytd_revenue`, `ytd_cogs`, `ytd_financing_margin`, `ytd_opname_impact`, `ytd_opex`) pada `public.monthly_closings`; membuat tabel `public.monthly_member_summaries` dengan constraint `UNIQUE (fiscal_year, period_month, member_id)`, FK `ON DELETE CASCADE`, 4 indeks (`idx_mms_year_month`, `idx_mms_member_year_month`, `idx_mms_closing_id`, `idx_mms_year_month_status`), fungsi & trigger `set_monthly_member_summaries_updated_at` / `trg_monthly_member_summaries_updated_at`, kebijakan RLS `(SELECT public.is_active_staff())` & `(SELECT public.is_admin())`, `GRANT ALL`, serta `NOTIFY pgrst, 'reload schema';`.
- `src/services/monthlyClosingService.ts` — Mengekspor `MonthlyMemberSummaryStatus`, `MonthlyMemberSummaryRow`, `MonthlyMemberSummaryRecord`, `mapMonthlyMemberSummaryRow`, `toMonthlyMemberSummaryRow`, dan `buildSnapshotFromClosingRecord`; memperluas `MonthlyClosingSnapshot` dengan properti opsional `memberSummaries` dan `rollForwardSource`; serta memperluas `MonthlyClosingRecord` dan `mapMonthlyClosingRow` dengan 6 field opsional YTD/opname secara backward-compatible.

## Verification
- Task 1 SQL structure check (`node -e` checking required SQL clauses in `supabase/migrations/20261130_create_monthly_member_summaries.sql`): ✅ Passed (`SQL checks passed`, exit code 0)
- Task 2 TypeScript check (`npx tsc --noEmit`): ✅ Passed (exit code 0, no output errors)
- Task 2 Vitest run (`npx vitest run src/services/monthlyClosingService.test.ts src/pages/admin/TutupBuku.test.tsx src/utils/yearEndClosingPdf.test.ts`): ✅ Passed (`3 passed (3)` test files, `11 passed (11)` tests: 3 in `monthlyClosingService.test.ts`, 3 in `yearEndClosingPdf.test.ts`, 5 in `TutupBuku.test.tsx`)

## Must-Haves Check
- [x] `supabase/migrations/20261130_create_monthly_member_summaries.sql` membuat tabel `public.monthly_member_summaries`, index FK/komposit, trigger `updated_at`, RLS staff/admin, serta menambahkan 6 kolom YTD/opname pada `public.monthly_closings`.
- [x] Kontrak TypeScript di `src/services/monthlyClosingService.ts` diekspor lengkap dan backward-compatible.
