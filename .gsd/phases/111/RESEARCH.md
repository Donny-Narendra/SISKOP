# Phase 111 Research: Master Data Sync Version & IndexedDB Cache (`anggota`, `deposit_types`, `loan_types`)

**Mode:** research (Level 2)  
**Date:** 2026-12-12  
**Status:** Complete (6/6 questions answered)

---

## 1. D1 Migration Number & Database Configuration

- **Latest migration:** `migrations/0013_d1_index_audit_tuning.sql` (verified via directory listing of `migrations/`).
- **Next migration filename:** `migrations/0014_create_sync_versions.sql`.
- **Wrangler D1 config (`wrangler.toml:5-9`):**
  - `binding = "DB"`
  - `database_name = "siskop-db"`
  - `migrations_dir = "migrations"`
- **Local migration command (`package.json:12`):**
  ```bash
  npm run d1:migrate:local
  # executes: wrangler d1 migrations apply siskop-db --local
  ```
- **Schema constraint:** Seed initial rows for `'anggota'`, `'deposit_types'`, `'loan_types'` using `INSERT OR IGNORE INTO sync_versions (table_name, version) VALUES ...` (no `INSERT OR REPLACE`), and bump versions using `INSERT INTO sync_versions (table_name, version, updated_at) VALUES (?, 1, datetime('now')) ON CONFLICT(table_name) DO UPDATE SET version = version + 1, updated_at = datetime('now')`.

---

## 2. Backend Helper Convention & Read-Only Endpoint Auth

- **Helper directory convention:** `functions/lib/` (NOT `functions/_lib/`). Existing files:
  - `functions/lib/audit.ts`
  - `functions/lib/auth.ts`
  - `functions/lib/d1Helpers.ts`
  - `functions/lib/dashboardMetrics.ts`
  - `functions/lib/fiscalMonthlySummary.ts` + `functions/lib/fiscalMonthlySummary.test.ts`
  - `functions/lib/types.ts`
  - **Recommended new files:** `functions/lib/syncVersions.ts`, `functions/lib/syncVersions.test.ts`, `functions/api/sync/versions.ts`, `functions/api/sync/versions.test.ts`.
- **Auth middleware (`functions/api/_middleware.ts:12-121`):**
  - Runs automatically on every `/api/*` route.
  - Only bypasses auth for `PUBLIC_API_PATHS` (`/api/auth/login`, `/api/auth/logout`, `/api/auth/setup`, `/api/auth/heartbeat`) and `GET /api/settings` (`_middleware.ts:12-17, 42-47`).
  - Extracts `siskop_session` cookie (`_middleware.ts:56`), verifies HS256 JWT (`_middleware.ts:61`), loads user from `users` table (`_middleware.ts:66-83`), enforces `is_active === 1` (`_middleware.ts:85`) and single active session `active_session_id === payload.sid` (`_middleware.ts:91`), and populates `context.data.user` and `context.data.sessionId` (`_middleware.ts:103-114`).
  - Read-only endpoints additionally guard defensively with `if (!context.data.user) return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);` (e.g., `functions/api/members/index.ts:56-58`, `functions/api/members/[id].ts:23-25`).
- **Response helper (`functions/lib/auth.ts:295-305`):**
  - `jsonResponse(data, status = 200, extraHeaders?: HeadersInit)` supports custom headers, so `GET /api/sync/versions` can return:
    ```ts
    return jsonResponse({ versions }, 200, { 'Cache-Control': 'no-store' });
    ```
- **Read-only constraint:** `GET /api/sync/versions?tables=anggota,deposit_types,loan_types` must execute strictly a single `SELECT table_name, version FROM sync_versions WHERE table_name IN (...)` (whitelisted against `ALLOWED_SYNC_TABLES = ['anggota', 'deposit_types', 'loan_types']`), returning `0` for any whitelisted table missing from the query result, with 0 writes.

---

## 3. Complete Inventory of Backend Writers to `anggota`, `deposit_types`, `loan_types`

Exact D1 table names confirmed in `migrations/0002_members_savings_loans.sql`:
- `anggota` (`migrations/0002_members_savings_loans.sql:12`)
- `deposit_types` (`migrations/0002_members_savings_loans.sql:54`)
- `loan_types` (`migrations/0002_members_savings_loans.sql:145`) — Note: there is **no** `loan_products` table; `/api/loans/products` queries `loan_types`.

None of the helpers in `functions/lib/` write to any of these three tables.

### 3A. Writers to `anggota` (7 files)

| File | HTTP Method(s) / Action | Lines | Execution Mode | Edge Cases & Bump Strategy |
|------|------------------------|-------|----------------|----------------------------|
| `functions/api/members/index.ts` | `POST` (create member) | `227-257` | Single `.run()` | Bump `'anggota'` once after insert (or batch with insert). |
| `functions/api/members/[id].ts` | `PUT`, `PATCH` (update member) | `236-238` | Single `.run()` | Returns early at line 229 if `setClauses.length === 0` (no write -> no bump). Bump `'anggota'` after `.run()`. |
| `functions/api/members/[id].ts` | `DELETE` (delete member) | `287` | Single `.run()` | Bump `'anggota'` after `.run()`. |
| `functions/api/members/batch.ts` | `POST` `action='update_satker'` | `62, 68, 74-75` | `executeChunkedBatch(..., 60)` | Computes `updatedCount` from `r.meta?.changes`. **Bump `'anggota'` 1x ONLY if `updatedCount > 0`.** |
| `functions/api/members/batch.ts` | `POST` `action='update_salary'` | `199, 206, 212-213` | `executeChunkedBatch(..., 60)` | Computes `updatedCount` from `r.meta?.changes`. **Bump `'anggota'` 1x ONLY if `updatedCount > 0`.** |
| `functions/api/members/batch.ts` | `POST` `action='import_members'` | `436, 480` | `executeChunkedBatch(..., 60)` | Uses dirty-check `ON CONFLICT(nrp) DO UPDATE ... WHERE ...`. Capture `results = await executeChunkedBatch(...)`, sum `meta?.changes ?? 0`, and **bump `'anggota'` 1x ONLY if total changes > 0.** |
| `functions/api/members/migrate.ts` | `POST` (fast path: pure members) | `295, 344-368` | `executeChunkedBatch(..., 60)` | Uses dirty-check `ON CONFLICT(nrp) DO UPDATE ... WHERE ...`. Capture `results` and **bump `'anggota'` 1x ONLY if total changes > 0.** |
| `functions/api/members/migrate.ts` | `POST` (full path: members + savings/loans) | `295, 865-874` | `executeChunkedBatch(..., 60)` | Executes member upserts + savings/loan statements in `statements`. **Bump `'anggota'` 1x** if `statements.length > 0` (or track member statement indices for `changes > 0`). |
| `functions/api/settlements/process.ts` | `POST` `mode='debtor_transition'` | `333-365` | `env.DB.batch([...])` | `UPDATE anggota SET nrp = ?, membership_status = 'PENDING_RESIGNED' ...`; verifies `batchRes[0]?.meta?.changes === 1`. Bump `'anggota'` once after confirming `changes === 1`. |
| `functions/api/settlements/process.ts` | `POST` `mode='instant_payoff'` / `'surplus_payout'` | `431-442, 569-582` | `env.DB.batch` or `executeChunkedBatch(..., 40)` | `UPDATE anggota SET nrp = ?, status = 'nonaktif', membership_status = 'RESIGNED' ...`; verifies `batchResults[0]?.meta?.changes === 1`. Bump `'anggota'` once after confirming `changes === 1`. |
| `functions/api/loans/repayments.ts` | `POST` (4 repayment modes via `appendResignCheckStatement`) | `176-207, 607, 859, 1142, 1392` | `executeChunkedBatch(..., 40)` | Conditionally appends `UPDATE anggota SET membership_status = 'READY_TO_RESIGN' ... WHERE id = ? AND membership_status = 'PENDING_RESIGNED'`. **Edge case:** For `ACTIVE` members this statement runs with `changes === 0`. Track its statement index in `statements` and **bump `'anggota'` 1x ONLY if `results[idx]?.meta?.changes > 0`** to avoid unnecessary version churn on normal loan repayments. |
| `functions/api/system/reset.ts` | `POST` `action='reset_transactional'` | `178-206` | `env.DB.batch(statements)` | Restores non-active members via `UPDATE anggota ...`; computes `restoredMembersCount` (`lines 203-206`). **Bump `'anggota'` 1x ONLY if `restoredMembersCount > 0`.** |
| `functions/api/system/reset.ts` | `POST` `action='reset_all_members'` | `86, 295-308` | `env.DB.batch(statements)` | Executes `DELETE FROM anggota`. **Bump `'anggota'` 1x** if `membersDeleted > 0` (or unconditionally after batch). |

*(Verified non-writer: `functions/api/deposits/rates.ts` and `action='update_lebaran_rate'` in `functions/api/members/batch.ts:221+` only write to `savings_rate_tiers` / `member_lebaran_rates`, NOT `anggota`.)*

### 3B. Writers to `deposit_types` (4 files)

| File | HTTP Method(s) / Action | Lines | Execution Mode | Edge Cases & Bump Strategy |
|------|------------------------|-------|----------------|----------------------------|
| `functions/api/deposits/types.ts` | `POST` (create) | `94-100` | Single `.run()` | Returns 200 `alreadyExists: true` at line 81 if code exists (no write -> no bump). Bump `'deposit_types'` after insert. |
| `functions/api/deposits/types.ts` | `PUT`, `PATCH` (update) | `171-178` | Single `.run()` | Bump `'deposit_types'` after `.run()`. |
| `functions/api/deposits/types.ts` | `DELETE` (delete) | `259-264` | `context.env.DB.batch([...])` | Can append `buildBumpSyncVersionStmt(context.env.DB, 'deposit_types')` directly to the atomic `batch([...])`. |
| `functions/api/deposit-types/bulk-import.ts` | `POST` (bulk upsert) | `106-156` | Chunked `context.env.DB.batch(statements)` | Tracks `imported` and `updated` from `res?.meta?.changes`. **Bump `'deposit_types'` 1x after loop ONLY if `imported + updated > 0`.** |
| `functions/api/deposits/import.ts` | `POST` (auto-seed standard types) | `310-336` | `executeChunkedBatch(..., 60)` | `INSERT OR IGNORE INTO deposit_types`. Capture `results`, **bump `'deposit_types'` 1x ONLY if total `meta?.changes > 0`.** |
| `functions/api/members/migrate.ts` | `POST` (auto-seed standard types) | `443-466, 484-486` | `executeChunkedBatch(..., 60)` | `INSERT OR IGNORE INTO deposit_types` in `seedStatements`. Track deposit seed indices and **bump `'deposit_types'` 1x ONLY if `changes > 0`.** |

### 3C. Writers to `loan_types` (3 files)

| File | HTTP Method(s) / Action | Lines | Execution Mode | Edge Cases & Bump Strategy |
|------|------------------------|-------|----------------|----------------------------|
| `functions/api/loans/products.ts` | `POST` (create) | `153-169` | Single `.run()` | Returns 200/409 before insert if duplicate (no write -> no bump). Bump `'loan_types'` after insert. |
| `functions/api/loans/products.ts` | `PUT`, `PATCH` (update) | `284-300` | Single `.run()` | Bump `'loan_types'` after `.run()`. |
| `functions/api/loans/products.ts` | `DELETE` (soft-deactivate OR hard-delete) | `384-388`, `396` | Single `.run()` | Both `softDeactivate` (`UPDATE loan_types SET is_active = 0`) and hard delete (`DELETE FROM loan_types`) must bump `'loan_types'`. **Test note:** `functions/api/loans/products.test.ts:19-56` mocks `.prepare().bind().first()` and `.run()` (NOT `.batch()`), so calling `bumpSyncVersion(context.env.DB, 'loan_types')` via `.run()` keeps existing tests passing cleanly. |
| `functions/api/loan-types/bulk-import.ts` | `POST` (bulk upsert) | `127-177` | Chunked `context.env.DB.batch(statements)` | Tracks `imported` and `updated` from `res?.meta?.changes`. **Bump `'loan_types'` 1x after loop ONLY if `imported + updated > 0`.** |
| `functions/api/members/migrate.ts` | `POST` (auto-seed `REGULER`) | `473-486` | `executeChunkedBatch(..., 60)` | `INSERT OR IGNORE INTO loan_types` in `seedStatements`. Track loan seed index and **bump `'loan_types'` 1x ONLY if `changes > 0`.** |

---

## 4. Frontend Auth / Logout Flow & Cache Purge Points

- **Auth state location:** `src/contexts/AuthContext.tsx` (note: directory is `src/contexts/`, not `src/context/`, and there is no `src/services/authService.ts`).
- **Session replacement event:** `src/lib/apiClient.ts:70-80` dispatches `SESSION_REPLACED_EVENT` (`'siskop:session-replaced'`) on HTTP 401 with `code === 'SESSION_REPLACED'`.
- **All UI logout buttons funnel through `auth.logout()`:**
  - `src/components/layout/AdminLayout.tsx:70-72`
  - `src/components/pos/BukaKasirModal.tsx:40-47`
  - `src/components/pos/POSHeader.tsx:262`
  - `src/pages/pos/OperatorOpnameOnlyPage.tsx:174-176`
- **Exact hooks in `src/contexts/AuthContext.tsx` where `clearAllMasterSyncCache()` must be called:**
  1. `logout()` `finally` block (`src/contexts/AuthContext.tsx:243-248`) — manual logout (`await clearAllMasterSyncCache().catch(() => {})` before/alongside `setUser(null)`).
  2. `handleSessionReplaced` listener (`src/contexts/AuthContext.tsx:136-142`) — session replaced on another device (`void clearAllMasterSyncCache()`).
  3. `verifyActiveSession()` when `!isValid` (`src/contexts/AuthContext.tsx:163-166`) — heartbeat detects expired/invalid session (`void clearAllMasterSyncCache()`).
  4. `refreshUser()` (`src/contexts/AuthContext.tsx:83-91`) & `bootstrapSession()` (`src/contexts/AuthContext.tsx:108-117`) when session is null/401 (`void clearAllMasterSyncCache()`).
  5. `login()` (`src/contexts/AuthContext.tsx:210-221`) — optional defense-in-depth on account switch (`await clearAllMasterSyncCache().catch(() => {})` before `setUser(normalized)`).

---

## 5. Frontend Master Data Fetch & Mutation Wiring

### Routes (`src/App.tsx`)
- `/admin/anggota` → `src/pages/admin/ManajemenAnggota.tsx` (`src/App.tsx:216-219`)
- `/admin/master-simpan-pinjam` → `src/pages/admin/ManajemenProdukSimpanPinjam.tsx` (`src/App.tsx:154-157`) *(Note: actual filename is `ManajemenProdukSimpanPinjam.tsx`, NOT `MasterSimpanPinjam.tsx`.)*

### 5A. `anggota` (`src/services/memberService.ts` + `ManajemenAnggota.tsx`)
- **Facade:** `src/services/koperasiService.ts:8` does `export * from './memberService'`.
- **Fetch functions:**
  - `fetchAllAnggotaPaged(options?: { forceRefresh?: boolean }): Promise<Anggota[]>` (`src/services/memberService.ts:189-192`) — currently calls `apiFetch<{ members?: Anggota[] }>('/api/members', { method: 'GET' })` and returns `Anggota[]`.
  - `fetchAnggota = fetchAllAnggotaPaged` (`memberService.ts:194`), `getAnggota()` delegates to `fetchAllAnggotaPaged()` (`memberService.ts:196-198`).
- **Page behavior (`src/pages/admin/ManajemenAnggota.tsx`):**
  - Pagination (`currentPage`, `itemsPerPage`, lines `300-301, 609-610`) and search/status/satker filters are **100% client-side**.
  - `loadData(forceRefresh = false)` (alias `fetchMembers`, lines `442-467`) runs `Promise.all([fetchAllAnggotaPaged({ forceRefresh }), getActiveSavingsRateTiers(), getActiveLoanTypes({ forceRefresh }), loadSavingsRateConfig(true)])`.
  - Initial mount (`line 439`) calls `loadData()` (uses cache if version matches).
  - Reload call sites after writes: `handleSave` (`line 568`), Excel migrations (`lines 677, 701, 846, 989, 1147`), and modal `onSuccess` callbacks (`lines 1836, 1842, 1849, 1857`) — can call `loadData(true)` / `fetchMembers(true)` AND/OR rely on service-level `invalidateMasterCache('anggota')`.
- **Service-level mutation functions to call `await invalidateMasterCache('anggota')`:**
  - `src/services/memberService.ts`: `createMember` (`line 99`), `addAnggota` (`line 200`), `updateAnggota` (`line 209`), `updateMemberSuspensionStatus` (`line 251`), `deleteAnggota` (`line 274`), `importMembersChunked` (`line 286`), `resetAllMembersData` (`line 1083`).
  - `src/services/koperasiService.ts`: `batchUpdateMemberSatker` (`line 78`).
  - `src/services/memberExcelService.ts`: `executeMigration` (`line 418`) — invalidate `'anggota'` (plus `'deposit_types'` / `'loan_types'` when savings/loans rows exist).
  - `src/services/settlementService.ts`: settlement process wrappers (`lines 121, 138, 156`).
  - `src/services/systemResetService.ts`: `executeSystemTransactionalReset` (`line 119`).
  - `src/services/salaryImportService.ts`: batch salary/THP update calls (`lines 595, 656, 669`).

### 5B. `deposit_types` (`src/services/depositManagementService.ts` + `ManajemenProdukSimpanPinjam.tsx`)
- **Facade:** `src/services/koperasiService.ts:10` does `export * from './depositManagementService'`.
- **Fetch function:**
  - `getDepositTypes(options?: { forceRefresh?: boolean }): Promise<DepositType[]>` (`src/services/depositManagementService.ts:79-112`).
  - **Important detail:** `getDepositTypes` fetches raw `DepositType[]` from `GET /api/deposits/types`, then enriches each item with `effective_amount` and `rate_source` using `getRateTiers(undefined, true)` + `buildSavingsRateResolver(...)`. Cache the **raw** `DepositType[]` from `/api/deposits/types` under table `'deposit_types'`, and keep the rate-tier enrichment outside the cached payload so tier changes are always reflected.
- **Mutations (`src/services/depositManagementService.ts`):**
  - `addDepositType` (`line 114`), `updateDepositType` (`line 124`), `deleteDepositType` (`line 134`), `bulkImportDepositTypes` (`line 158`) — all already call `clearTierCache()`; add `await invalidateMasterCache('deposit_types')` right alongside it.

### 5C. `loan_types` (`src/services/koperasiService.ts` + `src/services/loanService.ts` + `ManajemenProdukSimpanPinjam.tsx`)
- **Fetch functions:**
  - `getLoanTypes(options?: { forceRefresh?: boolean }): Promise<LoanType[]>` (`src/services/koperasiService.ts:497-515`) — fetches `GET /api/loans/products`, normalizes numbers/booleans, sorts by `name` (`id` locale).
  - `getActiveLoanTypes(options?: { forceRefresh?: boolean }): Promise<LoanType[]>` (`src/services/loanService.ts:376-389`) — fetches `/api/loans/products?active_only=true`; can reuse cached `'loan_types'` and filter `is_active === true` (or stay compatible with fail-open fallback).
  - `loanService.getAllLoanTypes()` (`src/services/loanService.ts:801-807`) — fetches `GET /api/loans/products`.
- **Mutations:**
  - `src/services/koperasiService.ts`: `addLoanType` (`line 517`), `updateLoanType` (`line 528`), `deleteLoanType` (`line 539`).
  - `src/services/loanService.ts`: `bulkImportLoanTypes` (`line 774`, re-exported by `koperasiService.ts:19`), `loanService.createLoanProduct` (`line 809`), `loanService.updateLoanProduct` (`line 820`), `loanService.deleteLoanProduct` (`line 834`).
  - All should call `await invalidateMasterCache('loan_types')`.
- **Page behavior (`src/pages/admin/ManajemenProdukSimpanPinjam.tsx`):**
  - `fetchData(forceRefresh = false)` (`lines 104-119`) calls `Promise.all([getDepositTypes({ forceRefresh }), getLoanTypes({ forceRefresh })])`.
  - Reload call sites after writes: `lines 156, 173, 248, 326, 347, 378, 458` — pass `forceRefresh = true`.
  - Filtering/rendering is client-side.

---

## 6. Test Setup, Verification Commands & Compatibility Notes

- **Test runner:** Vitest v5.0.2 (`package.json:15,56`), configured in `vite.config.ts:16-18` (`testTimeout: 10000`, Node environment — no `jsdom` or `fake-indexeddb` in dependencies).
- **Verification scripts (`package.json:12-17`):**
  - `npm run d1:migrate:local` (`wrangler d1 migrations apply siskop-db --local`)
  - `npm test` (`vitest run`)
  - `npm run typecheck` (`tsc --noEmit`)
  - `npm run typecheck:functions` (`tsc -p functions/tsconfig.json --noEmit`)
  - `npm run build` (`vite build`)
- **Existing test patterns:**
  - Backend: `functions/lib/fiscalMonthlySummary.test.ts`, `functions/api/loans/products.test.ts` (mock `D1Database` + mock `AppPagesFunction` context).
  - Frontend: `src/lib/apiClient.test.ts`, `src/services/*.test.ts`, `src/utils/*.test.ts`.
- **Critical compatibility requirement for existing frontend tests:**
  - Existing unit tests (`depositManagementService.test.ts`, `ManajemenAnggota.test.tsx`, `ManajemenProdukSimpanPinjam.test.tsx`, `savingsRateService.test.ts`, etc.) mock `apiFetch` ONLY for `/api/members`, `/api/deposits/types`, and `/api/loans/products` — they do **not** mock `/api/sync/versions`.
  - Therefore, `getServerSyncVersions` / `fetchMasterWithSyncCache` MUST **fail-open**: if `/api/sync/versions` throws, returns `undefined`, or lacks a valid numeric `versions[tableName]`, silently bypass cache and execute `fetcher()` directly without error.
  - Because Vitest runs in Node (where `globalThis.indexedDB` is undefined), the in-memory `Map` fallback will naturally be exercised in unit tests, and we can also test the IndexedDB code path with a lightweight mock `indexedDB` in `src/lib/masterSyncCache.test.ts`.

---

## Unknowns / Open Items

- None blocking. All 6 research questions were verified directly from source files.
