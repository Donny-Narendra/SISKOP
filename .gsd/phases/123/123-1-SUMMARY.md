---
phase: 123
plan: 1
completed_at: 2026-12-17T01:15:00Z
---

# Summary: Plan 123.1 — Backend Preview Stamps (`?action=preview-stamps`), Compact Member-Skipped Preview (`?skip_member_profiles=1`), & Parity Tests

## Results
- `3/3` tasks completed and atomically committed
- All backend Vitest suites (`yearEndPreviewStamps.test.ts` `6/6`, `yearEndExMemberShu.test.ts` `5/5`) and `npx tsc -p functions/tsconfig.json --noEmit` pass with exit code `0`
- `0` new D1 migrations, `0` writes to `audit_logs`, `0` writes to legacy tables, and `Rp 0` discrepancy verified between normal preview and `?skip_member_profiles=1`

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Add `?action=preview-stamps&year=YYYY`, `fetchYearEndPreviewStampsD1`, `buildYearEndPreviewStamp`, `parseYearEndPreviewOptionsFromUrl`, and `?action=preview` handler in `functions/api/year-end/index.ts` | `6e4777b5` | ✅ |
| 2 | Add `?skip_member_profiles=1` support, `previewStamp`, and `activeStoreCreditByMember` to `computeYearEndPreviewD1` and `functions/api/year-end/preview.ts` | `3013f662` | ✅ |
| 3 | Add backend Vitest suite `functions/api/year-end/__tests__/yearEndPreviewStamps.test.ts` and verify existing `yearEndExMemberShu.test.ts` + TypeScript strict compile | `e1febe1c` | ✅ |

## Deviations Applied
- [Rule 1 - Edge-Case Guard] Replaced `if (memberInputs.length === 0)` fallback trigger in `computeYearEndPreviewD1` with an explicit `usedMonthlyMemberSnapshot` boolean flag so that if all rows in `monthly_member_summaries` had zero contribution and `skipMemberProfiles=true` filtered `memberInputs` down to `[]`, it would not falsely re-run `live_recalculation`.

## Files Changed
- `functions/api/year-end/index.ts` — Added `STAMP_SYNC_TABLES`, `YearEndPreviewStampsD1`, `BuildYearEndPreviewStampParams`, `YearEndPreviewOptions`, `buildYearEndPreviewStamp`, `fetchYearEndPreviewStampsD1`, `parseYearEndPreviewOptionsFromUrl`, `?action=preview-stamps` & `?action=preview` GET routes, and `skipMemberProfiles` / `previewStamp` / `activeStoreCreditByMember` in `computeYearEndPreviewD1`
- `functions/api/year-end/preview.ts` — Reused `parseYearEndPreviewOptionsFromUrl` so `GET /api/year-end/preview` forwards `?skip_member_profiles=1` cleanly
- `functions/api/year-end/__tests__/yearEndPreviewStamps.test.ts` — Added 6 Vitest tests verifying auth/validation, strictly read-only `<=25` rows read (`0` queries on heavy tables, no `updated_at` on `fiscal_year_closings`), deterministic `previewStamp` sensitivity across all 6 stamp sources, `skip_member_profiles=1` skipping `SCAN anggota` (saving 894 `rows_read` in 894-member dataset) and omitting `LEFT JOIN anggota` on `monthly_member_summaries`, `Rp 0` discrepancy vs full mode (`monthly_member_summaries` + `live_recalculation`, `CASH_PAYOUT` + `ACCRUAL`, `CREDIT_SAVINGS` + `REALIZED_CASH`), and closed-year `previewStamp` parity

## Verification
- `npx vitest run functions/api/year-end/__tests__/yearEndPreviewStamps.test.ts`: ✅ Passed (`6/6` tests, 591ms)
- `npx vitest run functions/api/year-end/__tests__/yearEndExMemberShu.test.ts`: ✅ Passed (`5/5` tests, 566ms)
- `npx tsc -p functions/tsconfig.json --noEmit`: ✅ Passed (exit code `0`)

## Deferred
- None (Wave 2 frontend IndexedDB cache, 894-member hydration, `VIRTUAL_COMPUTED` 3-layer styling, and full empirical browser verification are scoped to `123-2-PLAN.md`).
