---
phase: 120
plan: 1
completed_at: 2026-12-16T22:52:13.0918228+07:00
---

# Summary: Plan 120.1 — D1 Index `products(updated_at)`, Indexed Delta Sync Endpoint, & Mutation Return Payloads

## Results
- 3/3 tasks completed and committed atomically
- Local D1 migration `0019_idx_products_updated_at.sql` applied strictly to `siskop-db --local` (never `--remote`) and verified in `sqlite_master` + `EXPLAIN QUERY PLAN`
- All backend TypeScript checks and Vitest suites passed (`147/147` tests across `20` backend test files; `37/37` targeted product/sync tests)
- 0 writes to `audit_logs` across all mutated endpoints

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Create and locally apply migration `0019_idx_products_updated_at.sql` | `863b9e14` | ✅ |
| 2 | Implement `GET /api/products?updated_after=` delta sync and refine structural-vs-routine product/stock mutations | `4adab75c` | ✅ |
| 3 | Add backend delta-sync tests in `functions/api/products/index.test.ts` and align `productsMutationHooks.test.ts` | `9214999f` | ✅ |

## Deviations Applied
None — executed as planned.

## Files Changed
- `migrations/0019_idx_products_updated_at.sql` — Added `CREATE INDEX IF NOT EXISTS idx_products_updated_at ON products (updated_at);` and applied strictly to `siskop-db --local`.
- `functions/api/products/index.ts` — Exported `ProductJoinedRow`, `serializeProduct`, `readProductsSyncVersion`, and `computeMaxProductUpdatedAt`; added `?updated_after=<ISO>` validation (400 on malformed/numeric input) + indexed `WHERE p.updated_at > ?` delta mode returning `{ items, delta: true, sync_version, server_max_updated_at }` (with `server_max_updated_at` sourced strictly from `products.updated_at`); added `sync_version` + `server_max_updated_at` to full-catalog `GET /api/products`; removed `bumpSyncVersion` from single-product `POST` while retaining it on `bulk_set_stock`, `delete_all`, and batch Excel upsert (`writtenCount > 0`).
- `functions/api/products/[id].ts` — Reused `serializeProduct` and `readProductsSyncVersion` from `./index`; removed `bumpSyncVersion` from `PUT`/`PATCH` and soft `DELETE` (`?soft=true` / `mode=deactivate`), returning serialized `product` + `sync_version`; preserved `bumpSyncVersion` on hard `DELETE` and returned `sync_version`.
- `functions/api/products/stock-movements.ts` — Removed `bumpSyncVersion` / `bumpSyncVersionStmt` from Case 1 (restock/purchase) and Case 2 (opname/adjustment/return); fetched updated `product_categories`-joined serialized `products` (chunked `IN`) / `product` + `sync_version` in responses.
- `functions/api/pos/checkout.ts` — Added `updated_products` (`{ id, stock, updated_at: nowIso }`) computed from `qtyByProduct` + `productMap` + `nowIso` to the 201 response with 0 extra D1 queries and 0 `sync_versions` bumps.
- `functions/api/products/index.test.ts` — Created 11 unit tests covering `401`/`400` validation, unwrapped `WHERE p.updated_at > ?` SQL & `server_max_updated_at` isolation from `sync_versions.updated_at`, 0-row delta responses, full-catalog/paginated backward compatibility, routine mutation return payloads, 0 `sync_versions` bumps, and 0 `audit_logs` writes.
- `functions/api/sync/productsMutationHooks.test.ts` — Updated 14 tests to verify Phase 120 structural-vs-routine separation, mutation response payloads (`product`/`products`/`updated_products`, ISO `updated_at`, `sync_version`), and 0 `audit_logs` writes.

## Verification
- `npx wrangler d1 migrations apply siskop-db --local`: ✅ Applied `0019_idx_products_updated_at.sql` (2 commands executed successfully)
- `npx wrangler d1 execute siskop-db --local --command "SELECT name, tbl_name, sql FROM sqlite_master WHERE type='index' AND name='idx_products_updated_at';"`: ✅ Returned `idx_products_updated_at` on `products`
- `npx wrangler d1 execute siskop-db --local --command "EXPLAIN QUERY PLAN SELECT ... WHERE p.updated_at > '2026-01-01T00:00:00.000Z' ORDER BY p.updated_at ASC, p.id ASC;"`: ✅ `SEARCH p USING INDEX idx_products_updated_at (updated_at>?)`
- `npx tsc -p functions/tsconfig.json --noEmit`: ✅ Exited 0 (0 errors)
- `npx vitest run functions/api/products/index.test.ts functions/api/sync/productsMutationHooks.test.ts functions/api/sync/mutationHooks.test.ts`: ✅ 3 test files passed (`37/37` tests)
- `npx vitest run functions/`: ✅ 20 test files passed (`147/147` tests)
