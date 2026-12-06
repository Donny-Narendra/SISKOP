# Phase 105 Plan 14 Summary: Suppliers, Purchase Returns D1 APIs & Return Pages Migration

**Status:** Complete
**Phase:** 105 — Pencabutan Total Dependensi Supabase, Sinkronisasi Migrasi D1 Cloud, dan Verifikasi Build Produksi SISKOP
**Plan:** 105-14 (Wave 4: Suppliers & Purchase Returns D1 Endpoints + Service, Pages & Tests Migration)

## Tasks Completed (3/3)

1. **Task 1 — Create D1 endpoints for suppliers and purchase returns (list, create, detail, update, complete claim)** (`86dc7d46`)
   - Created [functions/api/suppliers.ts](file:///C:/Users/Admin/.gemini/antigravity/worktrees/f7932d07-88f0-4655-b4ed-3cf7f20326a0/subagent-Exec-105-14-gsd-executor-4231056b/functions/api/suppliers.ts):
     - `onRequestGet`: checks `data.user`, queries `suppliers` ordered by `name ASC`, and returns `{ suppliers, total }`.
     - `onRequestPost`: checks `data.user` and `requireAdmin(context)`, validates non-empty `name`, inserts into `suppliers`, writes an audit log via `writeAuditLog`, and returns `{ success: true, supplier }` with HTTP 201.
   - Created [functions/api/purchase-returns/index.ts](file:///C:/Users/Admin/.gemini/antigravity/worktrees/f7932d07-88f0-4655-b4ed-3cf7f20326a0/subagent-Exec-105-14-gsd-executor-4231056b/functions/api/purchase-returns/index.ts):
     - `onRequestGet`: checks `data.user`; supports `generate_next_number=1&date=...` (and `return_prefix`) for `RBYYMM-XXXX` sequence generation, plus listing `purchase_returns` (`return_date DESC, created_at DESC`) with chunked `purchase_return_items` JOIN `products` (`sku`, `product_name`) and filters `status`/`claim_status`, `return_type`, and `return_prefix`.
     - `onRequestPost`: checks `data.user` and `requireAdmin(context)`, validates payload and product stock availability (aggregated per `product_id`), auto-generates `RBYYMM-XXXX` when `return_number` is empty, maps `claim_status` (`MENUNGGU_PENGGANTIAN` vs `HAPUS_BUKU`), executes atomic `env.DB.batch()` with `CASE WHEN stock >= ? THEN stock - ? ELSE NULL END` stock guard (triggering rollback via `products.stock` NOT NULL constraint on concurrent stock conflict), inserts `purchase_returns`, `purchase_return_items`, and `stock_movements` (`movement_type = 'return'`, `qty_out = qty`), records `writeAuditLog`, and returns `{ success: true, data: createdReturn }` (HTTP 201).
   - Created [functions/api/purchase-returns/[id].ts](file:///C:/Users/Admin/.gemini/antigravity/worktrees/f7932d07-88f0-4655-b4ed-3cf7f20326a0/subagent-Exec-105-14-gsd-executor-4231056b/functions/api/purchase-returns/%5Bid%5D.ts):
     - `onRequestGet`: checks `data.user`, loads return detail + joined items, returns `{ data: detail }` or HTTP 404.
     - `onRequestPut` / `onRequestPatch`: checks `data.user` and `requireAdmin(context)`, rejects `SELESAI_DIGANTI` (HTTP 409), validates minimum 10-char correction `reason` when provided, checks `return_number` uniqueness (HTTP 409), updates `purchase_returns`, records `writeAuditLog` (`UPDATE_RETURN`), and returns `{ success: true, data: updatedReturn }`.
   - Created [functions/api/purchase-returns/[id]/complete.ts](file:///C:/Users/Admin/.gemini/antigravity/worktrees/f7932d07-88f0-4655-b4ed-3cf7f20326a0/subagent-Exec-105-14-gsd-executor-4231056b/functions/api/purchase-returns/%5Bid%5D/complete.ts):
     - `onRequestPost`: checks `data.user` and `requireAdmin(context)`, enforces `return_type === 'PIUTANG_PENGGANTIAN'` and `claim_status === 'MENUNGGU_PENGGANTIAN'` (HTTP 409 otherwise), runs atomic `env.DB.batch()` using a `CASE` guard on `purchase_returns.claim_status` (`ELSE NULL` rolling back the entire batch on concurrent double-claim), restocks `products.stock = stock + qty`, inserts `stock_movements` (`movement_type = 'restock'`, `qty_in = qty`, `reference_id = returnId`, `reference_no = return_number`), records `writeAuditLog` (`COMPLETE_CLAIM`), and returns `{ success: true, return_id, claim_status: 'SELESAI_DIGANTI', items_restocked, total_restocked_qty, audit_log_id, completed_at }`.

2. **Task 2 — Migrate `purchaseReturnService.ts`, `InputReturPembelian.tsx`, and `ManajemenReturPembelian.tsx`** (`9f3c63e3`)
   - Migrated [src/services/purchaseReturnService.ts](file:///C:/Users/Admin/.gemini/antigravity/worktrees/f7932d07-88f0-4655-b4ed-3cf7f20326a0/subagent-Exec-105-14-gsd-executor-4231056b/src/services/purchaseReturnService.ts):
     - Removed `supabaseClient` and `auditService` imports; wired `apiFetch` to `GET /api/suppliers`, `GET /api/purchase-returns`, `GET /api/purchase-returns/:id`, `POST /api/purchase-returns`, `PUT /api/purchase-returns/:id`, and `POST /api/purchase-returns/:id/complete`; wired `generateNextReturnNumber` to `generateNextCompactRegister({ table: 'purchase_returns', column: 'return_number', prefix: 'RB', date, extraCodes })`.
     - Preserved all in-memory mock helpers (`setMockSuppliers`, `resetPurchaseReturnMockState`, etc.) and `shouldFallback`.
   - Migrated [src/pages/admin/InputReturPembelian.tsx](file:///C:/Users/Admin/.gemini/antigravity/worktrees/f7932d07-88f0-4655-b4ed-3cf7f20326a0/subagent-Exec-105-14-gsd-executor-4231056b/src/pages/admin/InputReturPembelian.tsx) and [src/pages/admin/ManajemenReturPembelian.tsx](file:///C:/Users/Admin/.gemini/antigravity/worktrees/f7932d07-88f0-4655-b4ed-3cf7f20326a0/subagent-Exec-105-14-gsd-executor-4231056b/src/pages/admin/ManajemenReturPembelian.tsx):
     - Removed `supabaseClient` imports and `fetchCurrentUser` (`supabase.auth.getUser()` + `pengelola` table queries); replaced with `useAuth()` mapped to `{ id: user.id, name: user.full_name || user.email || 'Pengelola', role: user.role }`.

3. **Task 3 — Update `purchaseReturnService.test.ts`** (`c706e5d5`)
   - Updated [src/services/purchaseReturnService.test.ts](file:///C:/Users/Admin/.gemini/antigravity/worktrees/f7932d07-88f0-4655-b4ed-3cf7f20326a0/subagent-Exec-105-14-gsd-executor-4231056b/src/services/purchaseReturnService.test.ts):
     - Removed `supabaseClient` and `auditService` mocks; added `vi.mock('../lib/apiClient', () => ({ apiFetch: vi.fn() }))`.
     - Added `apiFetch` coverage for `generateNextReturnNumber` (`/api/registers/next`), `getSuppliers`, `getPurchaseReturns`, `getPurchaseReturnDetail`, `createPurchaseReturn`, `updatePurchaseReturn`, and `completeReturnClaim` (`/api/purchase-returns/:id/complete`), including `ApiError` propagation (insufficient stock & 409 double-claim guard), while preserving all `isValidUUID`, `generateReturnNumber`, `shouldFallback`, pagination calculation, and in-memory mock fallback tests.

## Verification Evidence

Run after final code and test edits:

- `npx vitest run src/services/purchaseReturnService.test.ts` -> **Passed (1 file, 42/42 tests passed, exit code 0)**
- `npm run typecheck` (`tsc --noEmit`) -> **Passed (exit code 0)**
- `npx tsc -p functions/tsconfig.json --noEmit` -> **Passed (exit code 0)**
- `npx vitest run src/utils/receiptGenerator.test.ts` -> **Passed (1 file, 14/14 tests passed, exit code 0)**
- `git grep -n -i "supabase"` across all 8 modified files -> **0 matches (exit code 1)**

## Deviations Applied

1. **[Rule 3 - Blocking] Restored `@cloudflare/workers-types` in worktree `node_modules`:** The isolated git worktree's `node_modules` lacked `@cloudflare/workers-types` (`TS2688` during `npx tsc -p functions/tsconfig.json --noEmit`). Ran `npm ci` in the worktree to populate dependencies from `package-lock.json` and staged only explicit plan files so tracked `node_modules/` entries were never modified in git commits.
2. **[Rule 1 - Bug] Structural `isApiError` guard in `src/services/purchaseReturnService.ts`:** Replaced runtime `err instanceof ApiError` checks with a structural `isApiError` check (`name === 'ApiError' && typeof status === 'number'`) without a runtime `ApiError` import so unit tests using `vi.mock('../lib/apiClient', () => ({ apiFetch: vi.fn() }))` do not throw Vitest missing-export errors while real `ApiError` instances from `src/lib/apiClient.ts` continue to be identified identically.

## Deferred / Boundary Notes

- None. All 8 target files in Plan `105-14` are migrated, typechecked, and verified cleanly.
