---
phase: 111
plan: 5
wave: 3
gap_closure: false
depends_on: ["4"]
files_modified:
  - src/services/memberService.ts
  - src/services/memberExcelService.ts
  - src/services/settlementService.ts
  - src/services/systemResetService.ts
  - src/services/salaryImportService.ts
  - src/services/memberSyncCache.test.ts
autonomous: true
must_haves:
  truths:
    - "`fetchAllAnggotaPaged(options?)` (and `fetchAnggota` / `getAnggota`) in `src/services/memberService.ts` wraps `/api/members` GET via `loadSyncedMasterData` for `'anggota'`, returns `Anggota[]` cleanly for zero-arg legacy callers, forwards optional `{ forceRefresh, prefetchedVersions, onSyncMeta }`, and fails open when `/api/sync/versions` is unavailable."
    - "Every `anggota` write function (`createMember`, `addAnggota`, `updateAnggota`, `updateMemberSuspensionStatus`, `deleteAnggota`, `importMembersChunked`, `resetAllMembersData`, `memberExcelService.executeMigration`, `settlementService.processInstantPayoff/processDebtorTransition/processClearance`, `systemResetService.executeSystemTransactionalReset`, and `salaryImportService.applySalaryReconciliation/confirmSalaryReconciliation`) calls `await invalidateMasterCache('anggota')` after its mutation succeeds."
    - "`executeMigration` additionally invalidates `'deposit_types'` when migrated rows contain positive savings and `'loan_types'` when migrated rows contain `jumlah_pinjaman > 0`."
  artifacts:
    - path: src/services/memberService.ts
      provides: "Synced `fetchAllAnggotaPaged` and `anggota` cache invalidation across member CRUD, chunked import, and reset"
    - path: src/services/memberExcelService.ts
      provides: "Cache invalidation after Excel member migration"
    - path: src/services/settlementService.ts
      provides: "Cache invalidation after member resignation settlements"
    - path: src/services/systemResetService.ts
      provides: "Cache invalidation after transactional reset"
    - path: src/services/salaryImportService.ts
      provides: "Cache invalidation after batch salary/THP updates"
    - path: src/services/memberSyncCache.test.ts
      provides: "Service integration tests verifying cache hits, version bumps, fail-open compatibility, and mutation invalidations"
  key_links:
    - from: src/services/memberService.ts
      to: src/utils/masterSyncCache.ts
      via: "loadSyncedMasterData({ tableName: 'anggota', ... }) in fetchAllAnggotaPaged and invalidateMasterCache('anggota') in mutations"
---

# Plan 111.5: Wire `'anggota'` Master Cache & Invalidation Hooks in Member, Settlement, Reset & Salary Services

<objective>
Integrate `loadSyncedMasterData` into `fetchAllAnggotaPaged` (`src/services/memberService.ts`) and wire `invalidateMasterCache` into every frontend mutation service that modifies `anggota` (`memberService.ts`, `memberExcelService.ts`, `settlementService.ts`, `systemResetService.ts`, `salaryImportService.ts`), keeping all existing zero-arg callers and unit tests 100% backward compatible.

Purpose: Eliminate redundant `/api/members` D1 full-table downloads across refreshes while guaranteeing immediate browser cache invalidation whenever a member record is created, updated, imported, settled, or reset.
Output: Updated 5 service modules and new integration test file `src/services/memberSyncCache.test.ts`.
</objective>

<context>
Load for context:
- `.gsd/phases/111/RESEARCH.md` (Section 5A)
- `src/utils/masterSyncCache.ts`
- `src/services/memberService.ts`
- `src/services/memberExcelService.ts`
- `src/services/settlementService.ts`
- `src/services/systemResetService.ts`
- `src/services/salaryImportService.ts`
- `src/services/memberService.test.ts`
</context>

<tasks>

<task type="auto">
  <name>Wire `loadSyncedMasterData` & `invalidateMasterCache` into `memberService.ts`, `memberExcelService.ts`, `settlementService.ts`, `systemResetService.ts`, and `salaryImportService.ts`</name>
  <files>
    src/services/memberService.ts
    src/services/memberExcelService.ts
    src/services/settlementService.ts
    src/services/systemResetService.ts
    src/services/salaryImportService.ts
  </files>
  <action>
    Wire `masterSyncCache` helpers into all 5 member-domain service modules while preserving exact return types (`Promise<Anggota[]>`, etc.) for all existing callers.

    Steps:
    1. `src/services/memberService.ts`:
       - Import `{ loadSyncedMasterData, invalidateMasterCache, type SyncMetadata, type SyncVersionsResponse } from '../utils/masterSyncCache'`.
       - Export `export interface MasterFetchOptions { forceRefresh?: boolean; prefetchedVersions?: SyncVersionsResponse | null; onSyncMeta?: (meta: SyncMetadata) => void; }`.
       - Update `fetchAllAnggotaPaged(options?: MasterFetchOptions): Promise<Anggota[]>`:
         - Call `loadSyncedMasterData<Anggota[]>({ tableName: 'anggota', forceRefresh: options?.forceRefresh, prefetchedVersions: options?.prefetchedVersions, fetcher: async () => { const res = await apiFetch<{ members?: Anggota[] }>('/api/members', { method: 'GET' }); return Array.isArray(res?.members) ? res.members : []; } })`.
         - Invoke `options?.onSyncMeta?.({ version: result.version, source: result.source, syncedAt: result.syncedAt })` and return `result.data`.
       - Keep `export const fetchAnggota = fetchAllAnggotaPaged;` and `export async function getAnggota(options?: MasterFetchOptions): Promise<Anggota[]> { return fetchAllAnggotaPaged(options); }`.
       - Call `await invalidateMasterCache('anggota');` right after API mutation success in:
         `createMember`, `addAnggota`, `updateAnggota`, `updateMemberSuspensionStatus`, `deleteAnggota`, `importMembersChunked` (after chunk loops complete when `dedupedByNrp.size > 0`), and `resetAllMembersData` (right after `POST /api/system/reset` returns).
       - Do NOT alter `getMembersComprehensiveReport`, `getActiveMembersForLoan`, or `getAnggotaWithSimpanan` API call signatures so all assertions in `memberService.test.ts` remain untouched.
    2. `src/services/memberExcelService.ts`:
       - Import `{ invalidateMasterCache } from '../utils/masterSyncCache'`.
       - At the end of `executeMigration` (after chunked `/api/members/migrate` requests succeed, lines 406-434):
         - Always call `await invalidateMasterCache('anggota');`
         - If any row in `uniqueRows` has positive savings (`jumlah_simpanan_pokok > 0 || jumlah_simpanan_wajib > 0 || jumlah_simpanan_belanja > 0 || jumlah_simpanan_lebaran > 0`), also call `await invalidateMasterCache('deposit_types');`
         - If any row in `uniqueRows` has `Number(r.jumlah_pinjaman || 0) > 0`, also call `await invalidateMasterCache('loan_types');`
    3. `src/services/settlementService.ts`:
       - Import `{ invalidateMasterCache } from '../utils/masterSyncCache'`.
       - In `processInstantPayoff`, `processDebtorTransition`, and `processClearance`: call `await invalidateMasterCache('anggota');` right after `POST /api/settlements/process` succeeds.
    4. `src/services/systemResetService.ts`:
       - Import `{ invalidateMasterCache } from '../utils/masterSyncCache'`.
       - In `executeSystemTransactionalReset` (line 127, right alongside `clearTransactionalLocalCaches()`): call `await invalidateMasterCache('anggota');`.
    5. `src/services/salaryImportService.ts`:
       - Import `{ invalidateMasterCache } from '../utils/masterSyncCache'`.
       - In `applySalaryReconciliation` (before returning `true` on line 630, when `updatedCount > 0` or batch ran without error) AND in `confirmSalaryReconciliation` (after the chunk loop completes cleanly, lines 667-678): call `await invalidateMasterCache('anggota');`.

    AVOID: Modifying `src/services/koperasiService.ts` in this plan (owned by Plan 111.6 in the same wave).
    USE: Optional `MasterFetchOptions` parameter so all existing zero-arg calls and existing tests in `memberService.test.ts` remain 100% compatible.
  </action>
  <verify>
    npx vitest run src/services/memberService.test.ts
    npm run typecheck
  </verify>
  <done>
    All existing tests in `src/services/memberService.test.ts` pass unchanged, and `npm run typecheck` exits 0.
  </done>
</task>

<task type="auto">
  <name>Add `src/services/memberSyncCache.test.ts` verifying `'anggota'` sync cache and mutation invalidations</name>
  <files>
    src/services/memberSyncCache.test.ts
  </files>
  <action>
    Create `src/services/memberSyncCache.test.ts` verifying end-to-end service caching and invalidation across the 5 modified services.

    Steps:
    1. Stub `globalThis.fetch` for `/api/sync/versions?tables=anggota` and mock `../lib/apiClient` (`apiFetch`) in `beforeEach` + `await clearAllMasterSyncCache()`.
    2. Test `fetchAllAnggotaPaged()`:
       - Cold cache (`v1`): calls `/api/members` once, emits `onSyncMeta({ version: 1, source: 'network', ... })`.
       - Warm reload (`v1`): **0 calls** to `/api/members`, emits `onSyncMeta({ version: 1, source: 'cache', ... })`.
       - Server version bumped (`v2`): re-fetches `/api/members` once, emits `version: 2`, `source: 'network'`.
       - `forceRefresh: true` with `v2`: re-fetches `/api/members` once, emits `source: 'network'`.
    3. Test mutation invalidation:
       - Calling `createMember`, `updateAnggota`, `deleteAnggota`, `executeMigration`, `settlementService.processInstantPayoff`, `executeSystemTransactionalReset`, or `confirmSalaryReconciliation` clears `'anggota'` cache so the next `fetchAllAnggotaPaged()` call hits `/api/members` again even if version wasn't bumped in mock `fetch`.
    4. Verify `executeMigration` with savings & loan rows also invalidates `'deposit_types'` and `'loan_types'`.

    AVOID: Leaving mocked `globalThis.fetch` uncleaned across tests (`vi.unstubAllGlobals()` in `afterEach`).
    USE: `clearAllMasterSyncCache()` in `beforeEach` and explicit `apiFetch` call count assertions.
  </action>
  <verify>
    npx vitest run src/services/memberService.test.ts src/services/memberSyncCache.test.ts
    npm run typecheck
  </verify>
  <done>
    `src/services/memberService.test.ts` and `src/services/memberSyncCache.test.ts` pass 100%, and `npm run typecheck` exits 0.
  </done>
</task>

</tasks>

<verification>
After all tasks, verify:
- [ ] `fetchAllAnggotaPaged` / `getAnggota` sync `'anggota'` through `loadSyncedMasterData` with zero breaking changes for zero-arg callers.
- [ ] All 5 member-domain services (`memberService.ts`, `memberExcelService.ts`, `settlementService.ts`, `systemResetService.ts`, `salaryImportService.ts`) call `invalidateMasterCache('anggota')` after mutations.
- [ ] `npx vitest run src/services/memberService.test.ts src/services/memberSyncCache.test.ts` and `npm run typecheck` exit 0.
</verification>

<success_criteria>
- [ ] All 2 tasks verified passing
- [ ] Must-haves confirmed
- [ ] No regressions in tests
</success_criteria>
