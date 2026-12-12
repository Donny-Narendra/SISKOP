---
phase: 111
plan: 6
wave: 3
gap_closure: false
depends_on: ["4"]
files_modified:
  - src/services/depositManagementService.ts
  - src/services/savingsRateService.ts
  - src/services/loanService.ts
  - src/services/koperasiService.ts
  - src/services/productSyncCache.test.ts
autonomous: true
must_haves:
  truths:
    - "`getDepositTypes(options?)` in `src/services/depositManagementService.ts` caches ONLY the **raw** `DepositType[]` rows from `/api/deposits/types` via `loadSyncedMasterData` BEFORE applying `getRateTiers` + `buildSavingsRateResolver` enrichment, so tier edits always reflect immediately even on cache hit."
    - "`loadSavingsRateConfig(forceRefresh, options?)` in `src/services/savingsRateService.ts` optionally reads `'deposit_types'` via `loadSyncedMasterData` when `options?.useSyncedDepositTypes` is `true`, keeping default behavior 100% compatible with `savingsRateService.test.ts`."
    - "`getLoanTypes(options?)` in `koperasiService.ts` and `loanService.getAllLoanTypes(options?)` cache complete `'loan_types'` rows from `GET /api/loans/products` via `loadSyncedMasterData`; `getActiveLoanTypes(options?)` reads a fresh `'loan_types'` cache via `getCachedMasterIfFresh` when available (0 D1 reads) and otherwise calls `/api/loans/products?active_only=true` cleanly without overwriting `'loan_types'` with partial active-only rows and without breaking `loanService.test.ts`."
    - "All mutations (`addDepositType`, `updateDepositType`, `deleteDepositType`, `bulkImportDepositTypes`, `addLoanType`, `updateLoanType`, `deleteLoanType`, `bulkImportLoanTypes`, `loanService.createLoanProduct`, `loanService.updateLoanProduct`, `loanService.deleteLoanProduct`, and `koperasiService.batchUpdateMemberSatker`) invalidate the matching master cache table (`'deposit_types'`, `'loan_types'`, or `'anggota'`)."
  artifacts:
    - path: src/services/depositManagementService.ts
      provides: "Raw `deposit_types` IndexedDB caching before rate-tier enrichment + mutation invalidations"
    - path: src/services/savingsRateService.ts
      provides: "Optional synced `deposit_types` lookup inside `loadSavingsRateConfig`"
    - path: src/services/loanService.ts
      provides: "Synced `getAllLoanTypes`, cache-aware `getActiveLoanTypes`, and `loan_types` invalidations"
    - path: src/services/koperasiService.ts
      provides: "Synced `getLoanTypes`, `loan_types` invalidations, and `anggota` invalidation in `batchUpdateMemberSatker`"
    - path: src/services/productSyncCache.test.ts
      provides: "Integration tests for raw `deposit_types` tier re-enrichment on cache hit, `loan_types` full-vs-active isolation, and mutation invalidations"
  key_links:
    - from: src/services/depositManagementService.ts
      to: src/utils/masterSyncCache.ts
      via: "loadSyncedMasterData({ tableName: 'deposit_types', ... }) wrapping raw /api/deposits/types response"
    - from: src/services/koperasiService.ts
      to: src/utils/masterSyncCache.ts
      via: "loadSyncedMasterData({ tableName: 'loan_types', ... }) and invalidateMasterCache for loan_types & anggota"
---

# Plan 111.6: Wire `'deposit_types'`, `'loan_types'` & Satker Batch Cache Hooks in Product Services

<objective>
Integrate `loadSyncedMasterData`, `getCachedMasterIfFresh`, and `invalidateMasterCache` into `depositManagementService.ts`, `savingsRateService.ts`, `loanService.ts`, and `koperasiService.ts` (including `batchUpdateMemberSatker` -> `'anggota'`), caching raw `deposit_types` rows before tier enrichment and keeping full `'loan_types'` cache isolated from `?active_only=true` partial queries.

Purpose: Enable zero-row-read refreshes on `/admin/master-simpan-pinjam` and eliminate duplicate `/api/deposits/types` and `/api/loans/products` fetches across `/admin/anggota` and `/admin/master-simpan-pinjam` without breaking existing tests.
Output: Updated 4 service modules and new integration test file `src/services/productSyncCache.test.ts`.
</objective>

<context>
Load for context:
- `.gsd/phases/111/RESEARCH.md` (Sections 5A, 5B, 5C)
- `src/utils/masterSyncCache.ts`
- `src/services/depositManagementService.ts`
- `src/services/savingsRateService.ts`
- `src/services/loanService.ts`
- `src/services/koperasiService.ts`
- `src/services/depositManagementService.test.ts`
- `src/services/loanService.test.ts`
- `src/services/savingsRateService.test.ts`
</context>

<tasks>

<task type="auto">
  <name>Wire `'deposit_types'`, `'loan_types'`, and `batchUpdateMemberSatker` cache hooks into `depositManagementService.ts`, `savingsRateService.ts`, `loanService.ts`, and `koperasiService.ts`</name>
  <files>
    src/services/depositManagementService.ts
    src/services/savingsRateService.ts
    src/services/loanService.ts
    src/services/koperasiService.ts
  </files>
  <action>
    Update the 4 service files cleanly with backward-compatible optional `options` parameters.

    Steps:
    1. `src/services/depositManagementService.ts`:
       - Import `{ loadSyncedMasterData, invalidateMasterCache, type SyncMetadata, type SyncVersionsResponse } from '../utils/masterSyncCache'`.
       - Update `getDepositTypes(options?: { forceRefresh?: boolean; prefetchedVersions?: SyncVersionsResponse | null; onSyncMeta?: (meta: SyncMetadata) => void }): Promise<DepositType[]>`:
         - Wrap ONLY the raw `/api/deposits/types` GET fetch inside `loadSyncedMasterData<DepositType[]>({ tableName: 'deposit_types', forceRefresh: options?.forceRefresh, prefetchedVersions: options?.prefetchedVersions, fetcher: async () => { const res = await apiFetch<{ types?: DepositType[] }>('/api/deposits/types', { method: 'GET' }); return (res?.types || []) as DepositType[]; } })`.
         - Invoke `options?.onSyncMeta?.({ version: syncRes.version, source: syncRes.source, syncedAt: syncRes.syncedAt })`.
         - Keep the `getRateTiers(undefined, true)` + `buildSavingsRateResolver(tiers, rawDepositTypes)` enrichment AFTER `loadSyncedMasterData` returns `rawDepositTypes` so cached raw rows always reflect the newest tier overrides!
       - In `addDepositType`, `updateDepositType`, `deleteDepositType`, and `bulkImportDepositTypes`: call `await invalidateMasterCache('deposit_types');` right alongside `clearTierCache();`.
    2. `src/services/savingsRateService.ts`:
       - Import `{ loadSyncedMasterData, type SyncVersionsResponse } from '../utils/masterSyncCache'`.
       - Extend `loadSavingsRateConfig(forceRefresh = false, options?: { useSyncedDepositTypes?: boolean; forceDepositTypesRefresh?: boolean; prefetchedVersions?: SyncVersionsResponse | null }): Promise<SavingsRateResolver>`:
         - When `options?.useSyncedDepositTypes` is `true`, resolve `depositTypes` through `loadSyncedMasterData<DepositTypeRateRef[]>({ tableName: 'deposit_types', forceRefresh: options.forceDepositTypesRefresh ?? false, prefetchedVersions: options.prefetchedVersions, fetcher: async () => { const resp = await apiFetch<{ types?: DepositTypeRateRef[] }>('/api/deposits/types', { method: 'GET' }); return Array.isArray(resp?.types) ? resp.types : []; } })`, filter with the same `!('commitment_amount' in row)` predicate, and update `cachedDepositTypes`.
         - Keep the existing `else` branch unchanged when `options?.useSyncedDepositTypes` is not set.
    3. `src/services/loanService.ts`:
       - Import `{ loadSyncedMasterData, getCachedMasterIfFresh, getServerSyncVersions, invalidateMasterCache, type SyncMetadata, type SyncVersionsResponse } from '../utils/masterSyncCache'`.
       - Update `getActiveLoanTypes(options?: { forceRefresh?: boolean; prefetchedVersions?: SyncVersionsResponse | null; onSyncMeta?: (meta: SyncMetadata) => void }): Promise<LoanType[]>`:
         - If `!options?.forceRefresh`, check `serverVersion` from `options?.prefetchedVersions?.versions?.loan_types ?? (await getServerSyncVersions(['loan_types']))?.versions?.loan_types`. When `typeof serverVersion === 'number' && Number.isFinite(serverVersion) && serverVersion >= 0`, check `await getCachedMasterIfFresh<LoanType[]>('loan_types', serverVersion)`: if hit, call `options?.onSyncMeta?.(...)` and return `hit.data.filter((lt) => Boolean(lt.is_active))`!
         - Otherwise call `apiFetch<{ products?: LoanType[]; loan_types?: LoanType[] }>('/api/loans/products?active_only=true', { method: 'GET' })` and return `res.products || res.loan_types || []` (NEVER writing partial `?active_only=true` data into `'loan_types'` cache, and preserving exact `/api/loans/products?active_only=true` call assertions in `loanService.test.ts`!).
       - Update `loanService.getAllLoanTypes(options?: { forceRefresh?: boolean; prefetchedVersions?: SyncVersionsResponse | null; onSyncMeta?: (meta: SyncMetadata) => void }): Promise<LoanType[]>` to wrap `GET /api/loans/products` with `loadSyncedMasterData<LoanType[]>({ tableName: 'loan_types', ... })`.
       - Call `await invalidateMasterCache('loan_types');` after success in `bulkImportLoanTypes`, `loanService.createLoanProduct`, `loanService.updateLoanProduct`, and `loanService.deleteLoanProduct`.
    4. `src/services/koperasiService.ts`:
       - Import `{ loadSyncedMasterData, invalidateMasterCache, type SyncMetadata, type SyncVersionsResponse } from '../utils/masterSyncCache'`.
       - Update `batchUpdateMemberSatker`: after the batch loop succeeds (when `updatedCount > 0` or payloads were processed), call `await invalidateMasterCache('anggota');`.
       - Update `getLoanTypes(options?: { forceRefresh?: boolean; prefetchedVersions?: SyncVersionsResponse | null; onSyncMeta?: (meta: SyncMetadata) => void }): Promise<LoanType[]>`:
         - Wrap the raw `GET /api/loans/products` call inside `loadSyncedMasterData<LoanType[]>({ tableName: 'loan_types', forceRefresh: options?.forceRefresh, prefetchedVersions: options?.prefetchedVersions, fetcher: async () => { const res = await apiFetch<{ products?: LoanType[]; loan_types?: LoanType[] }>('/api/loans/products', { method: 'GET' }); return Array.isArray(res?.loan_types) ? res.loan_types : Array.isArray(res?.products) ? res.products : []; } })`, invoke `options?.onSyncMeta?.(...)`, then run the `.map(...)` normalization and `.sort(...)` on `syncRes.data`.
       - Call `await invalidateMasterCache('loan_types');` after success in `addLoanType`, `updateLoanType`, and `deleteLoanType`.

    AVOID: Caching `?active_only=true` partial results under key `'loan_types'` (would hide inactive loan types on `/admin/master-simpan-pinjam`), and avoid caching tier-enriched `deposit_types` objects (cache raw rows only).
    USE: `getCachedMasterIfFresh` in `getActiveLoanTypes` + full-table `loadSyncedMasterData` in `getLoanTypes` / `getAllLoanTypes` and `getDepositTypes`.
  </action>
  <verify>
    npx vitest run src/services/depositManagementService.test.ts src/services/loanService.test.ts src/services/savingsRateService.test.ts
    npm run typecheck
  </verify>
  <done>
    All existing tests in `depositManagementService.test.ts`, `loanService.test.ts`, and `savingsRateService.test.ts` pass 100%, and `npm run typecheck` exits 0.
  </done>
</task>

<task type="auto">
  <name>Add `src/services/productSyncCache.test.ts` verifying raw `deposit_types` tier re-enrichment, `loan_types` isolation, and invalidations</name>
  <files>
    src/services/productSyncCache.test.ts
  </files>
  <action>
    Create `src/services/productSyncCache.test.ts` verifying all `deposit_types`, `loan_types`, and `batchUpdateMemberSatker` sync behaviors.

    Steps:
    1. Stub `globalThis.fetch` for `/api/sync/versions` and mock `../lib/apiClient` (`apiFetch`) in `beforeEach` + `await clearAllMasterSyncCache()` + `clearTierCache()`.
    2. Test `getDepositTypes()`:
       - Cold cache (`v1`): calls `/api/deposits/types` once and enriches with `getRateTiers` (`effective_amount: 250000`, `rate_source: 'tier'`).
       - Second call (`v1`, after `clearTierCache()` with tier updated to `300000`): **0 calls** to `/api/deposits/types` (hit `'deposit_types'` cache!) while `effective_amount` updates cleanly to `300000`!
       - `addDepositType` / `updateDepositType` / `deleteDepositType` / `bulkImportDepositTypes` invalidate `'deposit_types'` cache.
    3. Test `getLoanTypes()` & `getActiveLoanTypes()`:
       - `getLoanTypes()` (`v1`) caches both active and inactive loan types; second call makes **0 calls** to `/api/loans/products`.
       - Subsequent `getActiveLoanTypes()` hits `'loan_types'` cache with **0 calls** to `/api/loans/products?active_only=true` and returns ONLY `is_active === true` rows.
       - Cold `getActiveLoanTypes()` (when `'loan_types'` is empty) calls `/api/loans/products?active_only=true` and does NOT populate `'loan_types'` cache with partial rows (`getLoanTypes()` afterwards still fetches full list).
       - `addLoanType`, `updateLoanType`, `deleteLoanType`, `bulkImportLoanTypes` invalidate `'loan_types'` cache.
    4. Test `batchUpdateMemberSatker` invalidates `'anggota'` cache.

    AVOID: Leaving mocked `globalThis.fetch` uncleaned (`vi.unstubAllGlobals()` in `afterEach`).
    USE: Explicit `apiFetch` call filtering assertions to prove 0 redundant D1 fetches on cache hit.
  </action>
  <verify>
    npx vitest run src/services/productSyncCache.test.ts src/services/depositManagementService.test.ts src/services/loanService.test.ts src/services/savingsRateService.test.ts
    npm run typecheck
  </verify>
  <done>
    All tests in `productSyncCache.test.ts` and the existing service test suites pass 100%, and `npm run typecheck` exits 0.
  </done>
</task>

</tasks>

<verification>
After all tasks, verify:
- [ ] `getDepositTypes` caches raw `deposit_types` before rate-tier enrichment and all deposit-type mutations invalidate `'deposit_types'`.
- [ ] `getLoanTypes` / `getAllLoanTypes` cache full `loan_types`, `getActiveLoanTypes` reads warm cache safely without corrupting inactive rows, and all loan-type mutations invalidate `'loan_types'`.
- [ ] `batchUpdateMemberSatker` invalidates `'anggota'`.
- [ ] `npx vitest run src/services/productSyncCache.test.ts src/services/depositManagementService.test.ts src/services/loanService.test.ts src/services/savingsRateService.test.ts` and `npm run typecheck` exit 0.
</verification>

<success_criteria>
- [ ] All 2 tasks verified passing
- [ ] Must-haves confirmed
- [ ] No regressions in tests
</success_criteria>
