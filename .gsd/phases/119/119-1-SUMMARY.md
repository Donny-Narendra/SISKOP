---
phase: 119
plan: 1
completed_at: 2026-12-14T09:10:00Z
---

# Summary: Plan 119.1 — Migration `0018_phase119_clearance_closing_shu.sql` (`--local`) & `anggota` API Status

## Results
- 2/2 tasks completed and committed atomically
- Local D1 migration `0018_phase119_clearance_closing_shu.sql` applied cleanly (`--local` ONLY; `--remote` untouched)
- All verifications passed (`wrangler d1 migrations apply --local`, `PRAGMA foreign_key_check`, `tsc -p functions/tsconfig.json --noEmit`, `vitest run functions/api/members/syncHooks.test.ts`, and Miniflare D1 E2E verification)

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Create and apply local-only migration `0018_phase119_clearance_closing_shu.sql` | `504a88fe` | ✅ |
| 2 | Update `/api/members` endpoints for `RESIGNED_DEBT` status and zero `audit_logs` | `bd664731` | ✅ |

## Deviations Applied
- **[Rule 2 - Missing Critical] D1 `db.batch()` FK Cascade Protection in `0018_phase119_clearance_closing_shu.sql`**: Empirical testing against Miniflare D1 (`node_modules/miniflare/dist/src/workers/d1/database.worker.js`) showed that `wrangler d1 migrations apply --local` executes migrations inside `this.state.storage.transaction()`, where SQLite treats `PRAGMA foreign_keys = OFF` as a no-op and `PRAGMA defer_foreign_keys = ON` does not prevent `ON DELETE CASCADE` / `ON DELETE SET NULL` when `DROP TABLE anggota` runs. To guarantee 100% preservation of all 17 FK child tables and 5 grandchild tables (including existing local rows in `member_lebaran_rates` and `member_deposits`), migration `0018` snapshots affected child/grandchild rows and `(id, member_id)` pairs into temporary `_bak_*` staging tables, restores them in topological order after `ALTER TABLE anggota_new RENAME TO anggota`, and drops all `_bak_*` staging tables prior to `PRAGMA foreign_key_check;`.

## Files Changed
- `migrations/0018_phase119_clearance_closing_shu.sql` — Rebuilt `anggota` (21 columns, added `'RESIGNED_DEBT'` to `membership_status` CHECK, preserved 4 non-redundant indexes without recreating `idx_anggota_nrp`) and `monthly_member_summaries` (45 columns including `closing_sisa_kliring INTEGER NOT NULL DEFAULT 0`, added `'RESIGNED_DEBT'` to `member_status` CHECK, preserved 2 non-redundant indexes without `idx_mms_year_month` or `idx_mms_year_month_status`), preserved all FK child/grandchild rows, and added additive SHU tracking columns on `member_settlements` (`shu_closing_id`, `shu_distributed_amount`, `shu_compensated_amount`, `shu_payout_mode`), `fiscal_year_closings` (`shu_accrued_payable`), `fiscal_monthly_summaries` (`closing_shu_accrued_payable`), and `monthly_closings` (`shu_accrued_payable`).
- `functions/api/members/index.ts` — Added `'RESIGNED_DEBT'` to exported `VALID_MEMBERSHIP_STATUSES`, exported `normalizeLegacyStatus()` forcing `'nonaktif'` for `'RESIGNED'` and `'RESIGNED_DEBT'`, supported `GET /api/members?status=RESIGNED_DEBT`, and removed `writeAuditLog` import and call from `onRequestPost`.
- `functions/api/members/[id].ts` — Imported `VALID_MEMBERSHIP_STATUSES` and `normalizeLegacyStatus` from `./index` so PUT/PATCH accepts `'RESIGNED_DEBT'` and maps it to legacy `status = 'nonaktif'`, and removed `writeAuditLog` import and calls from `handleUpdateMember` and `onRequestDelete`.

## Verification
- `npx wrangler d1 migrations apply siskop-db --local` — ✅ Passed (`87 commands executed successfully`, `0018_phase119_clearance_closing_shu.sql ✅`)
- `npx wrangler d1 execute siskop-db --local --command "PRAGMA foreign_key_check; SELECT sql FROM sqlite_master WHERE type='table' AND name IN ('anggota','monthly_member_summaries');"` — ✅ Passed (0 FK violations; both tables contain `'RESIGNED_DEBT'` in CHECK constraints; `closing_sisa_kliring` present on `monthly_member_summaries`; row counts preserved: `anggota: 894`, `member_lebaran_rates: 1`, `member_deposits: 1`, `sales: 2233`)
- `npx tsc -p functions/tsconfig.json --noEmit` — ✅ Passed (exit code 0)
- `npx vitest run functions/api/members/syncHooks.test.ts` — ✅ Passed (11/11 tests)
- Miniflare D1 E2E verification script (all 18 migrations from scratch + `POST`/`GET ?status=RESIGNED_DEBT`/`PUT`/`DELETE` + `monthly_member_summaries` insert with `'RESIGNED_DEBT'` & `closing_sisa_kliring`) — ✅ Passed (`auditQueriesCount: 0`, `fkViolations: 0`)
- Static audit on `functions/api/members/index.ts` & `functions/api/members/[id].ts` — ✅ Zero `audit_logs`, `writeAuditLog`, or `INSERT OR REPLACE` references

## Deferred
- None (remaining `RESIGNED_DEBT` frontend/service type updates in `src/services/memberService.ts` and `src/pages/admin/ManajemenAnggota.tsx` are scoped to Plan `119-13`).
