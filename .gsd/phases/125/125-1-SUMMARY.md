---
phase: 125
plan: 1
completed_at: 2026-12-19T12:03:00Z
duration_minutes: 2
---

# Summary: Plan 125.1 — Tighten `POST /api/products` & `need_cost_check` Alias

## Results
- 1/1 task completed (`27283be1`)
- All verifications passed (`tsc` exit `0`, Vitest `15/15` passed)
- 0 new D1 migrations, 0 writes to `audit_logs`, 0 writes to `stock_movements`

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Update single `POST /api/products` to 1 atomic batch write (0 `audit_logs`, atomic `bumpSyncVersionStmt`, existing product on `409`) & add `need_cost_check` alias on `GET /api/products` | `27283be1` | ✅ |

## Changes Made
- **`functions/api/products/index.ts`**:
  - Imported `bumpSyncVersionStmt` alongside `bumpSyncVersion` from `../../lib/syncVersion`.
  - Added `need_cost_check=1` / `need_cost_check=true` query parameter alias in `onRequestGet` mapped identically to `missing_buy_price` (`COALESCE(p.buy_price, 0) <= 0`) without altering pagination or existing callers.
  - Updated duplicate SKU lookup in single-product `onRequestPost` to select full joined row (`p.*` + `pc.name AS category_name` via `LEFT JOIN product_categories pc ON pc.id = p.category_id`) and return `409` with `{ error, existing_product: serializeProduct(duplicateSku) }`.
  - Replaced conditional `batch`/`run` in single-product `onRequestPost` with a single `env.DB.batch(batchStmts)` containing `insertStmt`, `bumpSyncVersionStmt(env.DB, 'products')`, and (when `isProductCritical(isActive, stock, minStockAlert)`) `buildCriticalStockDeltaUpdate(env.DB, 1, nowIso)`.
  - Removed the `await writeAuditLog(...)` call from single-product `onRequestPost`. (`writeAuditLog` remains imported only for admin bulk actions `bulk_set_stock` and `delete_all`.)
  - Kept `isAdmin || isOperatorAllowed` guard intact on single `POST` and confirmed `onRequestPut`, `onRequestPatch`, and `onRequestDelete` in `functions/api/products/[id].ts` remain admin-only (`requireAdmin`).
- **`functions/api/products/index.test.ts`**:
  - Updated `makeProductsMockDb` to increment `syncVersion` on `INSERT INTO sync_versions`, handle `INSERT INTO products`, track `batchedStatements`, simulate duplicate SKU lookups (`LOWER(TRIM(p.sku)) = LOWER(?)`), and expose `getStockMovementWrites()`.
  - Updated existing single `POST /api/products` test to assert atomic batching (`INSERT INTO products` + `INSERT INTO sync_versions` with `['products']`), incremented `sync_version` (`11 -> 12`), 0 `audit_logs` writes, and 0 `stock_movements` writes.
  - Added unit tests for:
    - Authorized POS `operator` `POST /api/products` (critical stock includes `dashboard_metrics` delta inside the same batch, `sync_version` `20 -> 21`, 0 `audit_logs`, 0 `stock_movements`).
    - Restricted `operator` (`restrictions: ['quick_add_product']`) rejected with `403` and 0 writes.
    - Duplicate SKU `409` response returning complete `existing_product` metadata with 0 writes.
    - `GET /api/products?need_cost_check=1` (paginated) and `?need_cost_check=true` matching `?missing_buy_price=1`.

## Deviations Applied
- `[Rule 1 - Enhancement]` Duplicate SKU query in `POST /api/products` uses `LEFT JOIN product_categories pc ON pc.id = p.category_id` to supply `category_name` required by `serializeProduct(ProductJoinedRow)` so `existing_product` carries accurate category metadata (`category_name` and `product_categories`) instead of `null`.

## Files Changed
- `functions/api/products/index.ts` — Atomic single-POST batching, `bumpSyncVersionStmt`, removed `writeAuditLog` on single insert, `existing_product` on `409`, `need_cost_check` query alias.
- `functions/api/products/index.test.ts` — Mock DB upgrades and test coverage for single POST batching, operator auth/403, `409 existing_product`, and `need_cost_check`.

## Verification
- `npx tsc -p functions/tsconfig.json --noEmit`: ✅ Exit code `0` (no output)
- `npx vitest run functions/api/products/index.test.ts`: ✅ `1 passed (1)`, `15 passed (15)` in `45ms`
- `functions/api/products/[id].ts` inspection: ✅ `PUT`, `PATCH`, `DELETE` all invoke `requireAdmin(context)` (unchanged)

## Deferred
- None.
