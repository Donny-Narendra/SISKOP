---
phase: 105
plan: 13
completed_at: 2026-12-06T14:59:30Z
duration_minutes: 12
---

# Summary: Plan 105.13 — POS Settings D1 API, Store Credit Modals & Legacy Banner Cleanup

## Results
- 3/3 tasks completed
- All plan verifications passed (`npx tsc -p functions/tsconfig.json --noEmit`, `npm run typecheck`, `npx vitest run` on all 3 paired test suites with 59/59 tests passing)
- Zero `supabase`, `postgrest`, `schema cache`, `isTableMigratedInSupabase`, `isPosSettingsMigratedInSupabase`, `isSchemaCacheError`, `public.audit_logs`, or `public.koperasi_profile` references across all 10 modified/created files

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Create `/api/pos/settings` endpoint and migrate `posSettingsService.ts` | `a619ee2b` | ✅ |
| 2 | Clean legacy Supabase banners/helpers in `PengaturanKasir`, `PengaturanKoperasi`, `settingsService` & migrate Store Credit modals | `483637c0` | ✅ |
| 3 | Update unit tests for `posSettingsService`, `settingsService`, and `PengaturanKoperasi` | `25c72e66` | ✅ |

## Deviations Applied
- **[Rule 3 - Blocking]** Ran `npm ci --prefer-offline` inside the isolated worktree (left unstaged in `node_modules/`) because `@cloudflare/workers-types` was missing from the worktree's initial `node_modules/`, blocking `npx tsc -p functions/tsconfig.json --noEmit`.
- **[Rule 2 - Missing Critical]** In `functions/api/pos/settings.ts` (`action: 'reset_history'`), added atomic `member_deposits.balance` restoration inside `env.DB.batch()` immediately before deleting `deposit_transactions WHERE payment_method = 'potong_simpanan_belanja'`, keeping Simpanan Belanja balances consistent with `functions/api/pos/checkout.ts` and the UI warning in `PengaturanKasir.tsx`.

## Deferred
- Pre-existing test assertion mismatch observed during optional regression run (untouched, out of scope for Plan 105.13): `src/components/pos/StoreCreditScheduleModal.test.tsx:208` expects `'Buku Besar Bon Toko'` which was removed in historical commit `87893276` when the modal footer text changed (`StoreCreditScheduleModal.test.tsx` passed 5/6; `BayarBonModal.test.tsx` passed 3/3).
- Pre-existing non-`audit_logs` phrasing in `src/pages/admin/PengaturanKoperasi.tsx` (lines 417 `migrasi 032 belum diterapkan` and 2257 `di skema public ... TRUNCATE ... CASCADE`) left untouched outside Plan 105.13's `public.audit_logs` cleanup scope.

## Files Changed
- `functions/api/pos/settings.ts` — Created Cloudflare Pages Function supporting `GET` (`pos_settings` row `id = 1` with boolean `allow_negative_stock` and defaults), admin-guarded `PUT`/`PATCH` (validating `max_hold_duration_minutes`, `allow_negative_stock`, `member_discount_percentage`, `receipt_paper_size`, `daily_opname_quota`, upserting `pos_settings`, and recording `writeAuditLog`), and `POST` (`cleanup_expired` restoring reserved stock for expired `parked_notes` & `sales` and returning `{ success: true, cleaned_count }`; admin-guarded `reset_history` atomically clearing the 13 POS/procurement/store-credit tables via `env.DB.batch()` while preserving `products` & `products.stock`, restoring `member_deposits.balance` for deleted `potong_simpanan_belanja` rows, recording `writeAuditLog`, and returning `{ success: true, deleted_sales, deleted_purchases, deleted_returns, message }`).
- `src/services/posSettingsService.ts` — Removed `supabaseClient`, `isPosSettingsMigratedInSupabase`, and `isSchemaCacheError`; migrated `getPosSettings`, `updatePosSettings`, `cleanupExpiredParkedSales`, and `resetPosTransactionsHistory` to `apiFetch` against `/api/pos/settings` while preserving in-memory cache and `localStorage` fallback.
- `src/pages/admin/PengaturanKasir.tsx` — Removed `isPosSettingsMigratedInSupabase`, `isLocalOnly` state, unused `Database`/`Sparkles` icon imports, and the `supabase/migrations/018_pos_settings_and_parked_auto_expire.sql` alert banner.
- `src/services/settingsService.ts` — Removed `isTableMigratedInSupabase()` and its JSDoc comment.
- `src/pages/admin/PengaturanKoperasi.tsx` — Removed `isTableMigratedInSupabase`, `isLocalOnly` state, `auditSchemaMigrated` state, both legacy Supabase SQL Editor migration banners (`017_create_koperasi_profile.sql` and `20261201_audit_logs_controls.sql`), and updated `public.audit_logs` UI labels to refer to `audit_logs` D1.
- `src/components/pos/BayarBonModal.tsx` — Removed `supabaseClient` import and migrated `generateNextCompactRegister` call to the single-argument D1 signature.
- `src/components/pos/StoreCreditScheduleModal.tsx` — Removed `supabaseClient` import and migrated `generateNextCompactRegister` call to the single-argument D1 signature.
- `src/services/posSettingsService.test.ts` — Removed `supabaseClient` mock and `isPosSettingsMigratedInSupabase` test; migrated all 15 unit tests to mock `../lib/apiClient` (`apiFetch` / `ApiError`).
- `src/services/settingsService.test.ts` — Removed `supabaseClient` mock and `isTableMigratedInSupabase` test; migrated all 14 unit tests to mock `../lib/apiClient` (`apiFetch` / `ApiError`).
- `src/pages/admin/PengaturanKoperasi.test.tsx` — Removed `isTableMigratedInSupabase` from `settingsService` mock and cleaned `public.` prefixes from `truncatedTables` mock data (30/30 tests passing).

## Verification
- `npx tsc -p functions/tsconfig.json --noEmit`: ✅ Passed (exit code 0)
- `npm run typecheck` (`tsc --noEmit`): ✅ Passed (exit code 0)
- `npx vitest run src/services/posSettingsService.test.ts src/services/settingsService.test.ts src/pages/admin/PengaturanKoperasi.test.tsx`: ✅ Passed (`3` test files, `59` tests passed: `15` + `14` + `30`)
- `npx tsx -e "import { onRequestGet, onRequestPut, onRequestPost } from './functions/api/pos/settings'; console.log(typeof onRequestGet, typeof onRequestPut, typeof onRequestPost);"`: ✅ Passed (`function function function`, exit code 0)
- `Select-String` scan across all 10 files for `supabase|postgrest|schema cache|isTableMigratedInSupabase|isPosSettingsMigratedInSupabase|isSchemaCacheError|public\.audit_logs|public\.koperasi_profile`: ✅ Passed (`0` matches, exit code 0)
