---
phase: 105
plan: 15
completed_at: 2026-12-06T15:04:00Z
duration_minutes: 12
---

# Summary: Plan 105.15 — Inventory Mutations & Stock Opname D1 APIs + Migration

## Results
- 3 tasks completed atomically (`3` task commits)
- All verifications passed (`tsc -p functions/tsconfig.json --noEmit`, `npm run typecheck`, `vitest`)
- Zero `supabaseClient`, `supabasePagination`, or `pengelola` references remain in migrated files

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Create `/api/products/mutations` and `/api/stock-opname/index` endpoints | `f3f02bb8` | ✅ |
| 2 | Create `/api/stock-opname/tasks` and `/api/stock-opname/operators` endpoints | `f244d456` | ✅ |
| 3 | Migrate `inventoryMutationService.ts`, `stockOpnameService.ts`, `StockOpnameAudit.tsx`, and paired tests | `3012107d` | ✅ |

## Deviations Applied
- **[Rule 3 - Blocking] Restored missing `@cloudflare/workers-types` in worktree `node_modules`**: The isolated worktree lacked `@cloudflare/workers-types` (unmet dependency blocking `npx tsc -p functions/tsconfig.json --noEmit`). Executed `npm ci --offline --no-audit --no-fund` to install from local npm cache, then restored tracked `node_modules` files via `git checkout -- node_modules` so no dependency changes leak into git diffs.
- **[Rule 1 - Compatibility] Preserved 4-mode operator access normalization in `functions/api/stock-opname/operators.ts`**: Kept the canonical `034_pengelola_deactivation_lifecycle.sql` / `normalizeOperatorAccessUpdate` rule where setting `opname_only_login = true` automatically ensures `can_access_opname = true` without stripping `can_access_pos = true` when explicitly enabled (preserving `StockOpnameAudit.tsx`'s *"Cek Fisik Utama (+ Opsi Kasir)"* mode), while forcing `opname_only_login = true` when `can_access_pos = false` and rejecting disabling both POS and Opname.

## Files Changed
- `functions/api/products/mutations.ts` - Created Cloudflare Pages D1 GET endpoint supporting `mode=products|mutations|ledger`, querying `v_inventory_mutations` joined with `products`, computing prior balance, chronological `balance_after`, search filtering, and KPIs.
- `functions/api/stock-opname/index.ts` - Created D1 GET/POST handler supporting `active_cycle`/`progress`, `comparison_list` (with post-count `v_inventory_mutations` delta calculation), `operator_kpis`, strict blind-count `operator_blind_tasks` (omitting all stock/snapshot/cost fields), `ensure_daily_tasks`/`generate_schedule`, and admin `complete_cycle`.
- `functions/api/stock-opname/tasks.ts` - Created D1 POST handler supporting `submit_blind_count`, `request_recount`, `submit_recount`, `resolve_task` & `resolve_bulk_zero` (with `toIntRupiah`, `executeChunkedBatch`, `stock_opname_adjustments` `OPN-YYYYMMDD-...`, and `writeAuditLog`), `defer_missed_tasks`, and `reassign_tasks`.
- `functions/api/stock-opname/operators.ts` - Created D1 GET/PUT/PATCH/POST handler querying `users` (`full_name AS nama`) for `operators`, `access_configs`, and `current_access`, plus admin access updates with automatic pending-task reassignment and audit logging.
- `src/services/inventoryMutationService.ts` - Removed `supabaseClient` and `retail-report.service` pagination helpers; migrated `getAllProductsForFilter`, `getInventoryMutations`, and `getProductStockLedger` to `apiFetch('/api/products/mutations?...')` while preserving offline mock-store resilience.
- `src/services/stockOpnameService.ts` - Removed `supabaseClient`, `supabasePagination`, and `posSettingsService` dependencies; migrated all cycle, blind-count, recount, reconciliation, KPI, handover, and operator-access functions to `/api/stock-opname/*` while retaining all pure helpers and compatibility aliases.
- `src/pages/admin/StockOpnameAudit.tsx` - Replaced `supabase.auth.getUser()` with `useAuth()` from `src/contexts/AuthContext.tsx`.
- `src/services/inventoryMutationService.test.ts` - Replaced `supabaseClient` mocks with `apiFetch` mocks testing `/api/products/mutations` integration alongside all pure helper and ledger math tests (`17` tests).
- `src/services/stockOpnameService.test.ts` - Replaced `supabaseClient` mocks with `apiFetch` and isolated `./posSettingsService` mocks testing `/api/stock-opname/*` routing alongside all sorting, rotation, post-count mutation, KPI, and access-normalization pure tests (`12` tests).

## Verification
- `npx tsc -p functions/tsconfig.json --noEmit`: ✅ Passed (exit code `0`)
- `npm run typecheck`: ✅ Passed (exit code `0`)
- `npx vitest run src/services/inventoryMutationService.test.ts src/services/stockOpnameService.test.ts`: ✅ Passed (`2` test files, `29/29` tests passed)
- `npx vitest run src/utils/mutationExporter.test.ts`: ✅ Passed (`1` test file, `11/11` tests passed)
- Legacy reference scan (`Select-String` for `supabase|supabasePagination|pengelola` across all 9 plan files): ✅ `0` matches

## Deferred
- None.
