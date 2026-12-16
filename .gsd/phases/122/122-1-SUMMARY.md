---
phase: 122
plan: 1
completed_at: 2026-12-16T18:00:00Z
---

# Summary: Plan 122.1 — Backend Indexed Delta Sync (`created_after`), Lightweight EOD, & Receipt Endpoint Verification

## Results
- 3/3 tasks completed atomically (`a0d291a7`, `23f6f9d7`, `0c617b93`)
- Local D1 `EXPLAIN QUERY PLAN` verified `idx_sales_created_at` (`sales` delta) and `idx_sale_items_sale_id` (`sale_items` receipt lookup) without adding any migration on `sales`
- Created and applied `migrations/0021_idx_cashier_shifts_delta.sql` strictly to `siskop-db --local` (0 `--remote` calls), turning `cashier_shifts` delta lookup into `MULTI-INDEX OR` (`SEARCH cs USING INDEX ...`) when paired with `ORDER BY +cs.opened_at DESC`
- Backend Vitest suites (`retail.test.ts` 7/7, `receiptDetail.test.ts` 4/4), regression suites (`retailReport.test.ts` 13/13, `savingsMatrixService.test.ts` 45/45), and `npx tsc -p functions/tsconfig.json --noEmit` all passed with 0 errors and 0 `audit_logs` writes

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Verify `--local` D1 `EXPLAIN QUERY PLAN` for `sales`, `cashier_shifts`, and `sale_items`, and apply `--local`-only `0021_idx_cashier_shifts_delta.sql` | `a0d291a7` | ✅ |
| 2 | Upgrade `GET /api/reports/retail?section=eod` for lightweight COGS/gross_profit, indexed `created_after` delta sync, and shift delta | `23f6f9d7` | ✅ |
| 3 | Create backend Vitest suites `functions/api/reports/retail.test.ts` and `functions/api/pos/sales/receiptDetail.test.ts` | `0c617b93` | ✅ |

## Deviations Applied
- `[Rule 1 - Query Planner Optimization]` In `fetchShiftsWithLiveSales`, SQLite's query planner still selected `SCAN cs USING INDEX idx_cashier_shifts_opened_at` when `ORDER BY cs.opened_at DESC` remained unmasked even after creating partial indexes `idx_cashier_shifts_open_status` and `idx_cashier_shifts_closed_at`. Applied `ORDER BY +cs.opened_at DESC` in delta mode (`createdAfter` present), which `--local` D1 `EXPLAIN QUERY PLAN` confirmed enables `MULTI-INDEX OR` across `idx_cashier_shifts_open_status`, `idx_cashier_shifts_opened_at`, and `idx_cashier_shifts_closed_at` while preserving identical TEXT descending sort order.
- `[Rule 3 - Blocking]` Added `ASSETS: { fetch: async () => new Response() }` to `env` in `functions/api/reports/retail.test.ts` and `functions/api/pos/sales/receiptDetail.test.ts` after `npx tsc -p functions/tsconfig.json --noEmit` flagged `Property 'ASSETS' is missing`.

## Files Changed
- `migrations/0021_idx_cashier_shifts_delta.sql` — Created partial indexes `idx_cashier_shifts_open_status` (`WHERE status = 'open'`) and `idx_cashier_shifts_closed_at` (`WHERE closed_at IS NOT NULL`) on `cashier_shifts`, applied strictly `--local`.
- `functions/api/reports/retail.ts` — Added `isValidIsoTimestamp` and `computeMaxCreatedAt`; upgraded `fetchShiftsWithLiveSales` to filter `(cs.status = 'open' OR cs.opened_at > ? OR (cs.closed_at IS NOT NULL AND cs.closed_at > ?))` with `ORDER BY +cs.opened_at DESC` in delta mode (0 shift-sales queries when 0 shifts match); upgraded `fetchEodReport` and `onRequestGet` for validated `?created_after=` (`s.created_at > ? AND +s.transaction_date BETWEEN ? AND ? ORDER BY s.created_at ASC`), lightweight per-sale `total_cogs`/`gross_profit` aggregation via chunked `WHERE si.sale_id IN (...)` (`<= 80` params, 0 `sale_items` queries when empty, `?include_items=1` opt-in), `sync_mode`, `delta`, `server_max_created_at`, and `server_now` with 0 `audit_logs` writes.
- `functions/api/reports/retail.test.ts` — Added 7 Vitest tests verifying 401/400 guards, lightweight EOD payload & `savingsMatrixService` compatibility, 85-row `<= 80` chunking, `?include_items=1`, `created_after` delta SQL & 0-row short-circuit, shift delta matching, and 0 `audit_logs`/write statements.
- `functions/api/pos/sales/receiptDetail.test.ts` — Added 4 Vitest tests verifying `GET /api/pos/sales/:id` 401/400/404/200 receipt items contract, `WHERE si.sale_id = ?` (`idx_sale_items_sale_id`) query shape, `flexible_credits` `credit_due_date` lookup, and 0 `audit_logs`/write statements.

## Verification
- `npx wrangler d1 execute siskop-db --local --command "EXPLAIN QUERY PLAN SELECT s.id, s.created_at FROM sales s WHERE ..."`: ✅ `SEARCH s USING INDEX idx_sales_created_at (created_at>?)`
- `npx wrangler d1 execute siskop-db --local --command "EXPLAIN QUERY PLAN SELECT si.id, si.sale_id FROM sale_items si ..."`: ✅ `SEARCH si USING INDEX idx_sale_items_sale_id (sale_id=?)`
- `npx wrangler d1 migrations apply siskop-db --local`: ✅ Applied `0021_idx_cashier_shifts_delta.sql` (3 commands executed successfully)
- `npx wrangler d1 execute siskop-db --local --command "EXPLAIN QUERY PLAN SELECT cs.id FROM cashier_shifts cs WHERE (cs.status = 'open' OR cs.opened_at > ... OR (cs.closed_at IS NOT NULL AND cs.closed_at > ...)) ORDER BY +cs.opened_at DESC;"`: ✅ `MULTI-INDEX OR` (`idx_cashier_shifts_open_status`, `idx_cashier_shifts_opened_at`, `idx_cashier_shifts_closed_at`)
- `npx tsc -p functions/tsconfig.json --noEmit`: ✅ Exited 0
- `npx vitest run functions/api/reports/retail.test.ts`: ✅ `7 passed (7)`
- `npx vitest run functions/api/pos/sales/receiptDetail.test.ts`: ✅ `4 passed (4)`
- `npx vitest run src/services/retailReport.test.ts`: ✅ `13 passed (13)`
- `npx vitest run src/services/savingsMatrixService.test.ts`: ✅ `45 passed (45)`

## Deferred
- Frontend IndexedDB cache (`src/utils/retailReportCache.ts`), `retail-report.service.ts` delta sync & lazy receipt cache, and `posCheckoutService.ts` in-place patch (Plan 122.2).
- UI migration on `/admin/laporan-retail` & `SaleReceiptModal.tsx` with 3-layer Option B `DataOrigin` coloring (Plan 122.3).
- Remote D1 migrations (`0014`–`0021`) MUST NOT be applied to `--remote` without explicit user approval.
