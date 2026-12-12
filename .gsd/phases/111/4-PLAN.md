---
phase: 111
plan: 4
wave: 2
gap_closure: false
depends_on: ["1"]
files_modified:
  - src/utils/masterSyncCache.ts
  - src/utils/masterSyncCache.test.ts
  - src/contexts/AuthContext.tsx
  - src/contexts/AuthContext.test.tsx
autonomous: true
must_haves:
  truths:
    - "`src/utils/masterSyncCache.ts` persists master data in native browser `IndexedDB` (`siskop_master_cache_v1`, store `master_tables`, keyPath `tableName`) with automatic non-throwing fallback to an in-memory `Map` and zero new dependencies."
    - "`getServerSyncVersions(tables)` deduplicates concurrent in-flight version checks (including superset coverage), fails open to `null` on offline/error/unmocked-test environments, and uses `fetch` with `credentials: 'include'` + `cache: 'no-store'` (never stealing `apiFetch.mockResolvedValueOnce` in existing unit tests)."
    - "`loadSyncedMasterData<T>({ tableName, fetcher, forceRefresh, prefetchedVersions })` returns `{ data, version, source: 'cache' | 'network', syncedAt }`, performs 0 `fetcher()` calls on version-matched cache hit, re-fetches on version bump or `forceRefresh: true`, and fails open to `fetcher()` when server versions are unavailable."
    - "`clearAllMasterSyncCache()` purges all cached tables from IndexedDB + in-memory fallback and is wired into all logout, session-replacement, invalid-heartbeat, null-bootstrap/refresh, and login/setup account-switch paths in `src/contexts/AuthContext.tsx`."
  artifacts:
    - path: src/utils/masterSyncCache.ts
      provides: "IndexedDB + memory-fallback master sync cache engine and in-flight version deduplicator"
    - path: src/utils/masterSyncCache.test.ts
      provides: "Unit tests covering cold fetch, cache hit, version bump, forceRefresh, dedup, fail-open, mocked IndexedDB, and full purge"
    - path: src/contexts/AuthContext.tsx
      provides: "Automatic PII master cache purge on logout, session invalidation, and account switch"
    - path: src/contexts/AuthContext.test.tsx
      provides: "Tests verifying `clearAllMasterSyncCache()` invocation on logout, session replacement, invalid heartbeat, null `/api/auth/me`, and login"
  key_links:
    - from: src/utils/masterSyncCache.ts
      to: /api/sync/versions
      via: "fetch('/api/sync/versions?tables=...', { method: 'GET', credentials: 'include', cache: 'no-store' })"
    - from: src/contexts/AuthContext.tsx
      to: src/utils/masterSyncCache.ts
      via: "clearAllMasterSyncCache() on logout, handleSessionReplaced, verifyActiveSession(!isValid), refreshUser/bootstrap null, and login/setup"
---

# Plan 111.4: Frontend IndexedDB Cache Engine (`masterSyncCache.ts`) & Auth Session Purge (`AuthContext.tsx`)

<objective>
Implement the zero-dependency browser `IndexedDB` + in-memory fallback sync cache engine (`src/utils/masterSyncCache.ts`) and hook `clearAllMasterSyncCache()` into every logout, session-invalidation, and account-switch path in `src/contexts/AuthContext.tsx` so cached member PII is wiped cleanly when a session ends.

Purpose: Provide a resilient, fail-open client-side cache synchronization engine and ensure zero PII remains in browser storage after logout or session expiry.
Output: `src/utils/masterSyncCache.ts`, `src/utils/masterSyncCache.test.ts`, updated `src/contexts/AuthContext.tsx`, and `src/contexts/AuthContext.test.tsx`.
</objective>

<context>
Load for context:
- `.gsd/phases/111/RESEARCH.md` (Sections 4 & 6)
- `src/lib/apiClient.ts`
- `src/contexts/AuthContext.tsx`
- `src/lib/apiClient.test.ts`
</context>

<tasks>

<task type="auto">
  <name>Create `src/utils/masterSyncCache.ts` with IndexedDB, in-memory fallback, deduplication, and fail-open behavior</name>
  <files>
    src/utils/masterSyncCache.ts
  </files>
  <action>
    Create `src/utils/masterSyncCache.ts` with native `IndexedDB` + safe `Map` fallback and zero external dependencies.

    Steps:
    1. Define constants & types:
       - `export const MASTER_SYNC_DB_NAME = 'siskop_master_cache_v1';`
       - `export const MASTER_SYNC_DB_VERSION = 1;`
       - `export const MASTER_SYNC_STORE_NAME = 'master_tables';`
       - `export type SyncMasterTable = 'anggota' | 'deposit_types' | 'loan_types';`
       - `export interface SyncVersionsResponse { versions: Record<string, number>; updatedAt: Record<string, string>; }`
       - `export interface SyncMetadata { version: number; source: 'cache' | 'network'; syncedAt: string; }`
       - `export interface SyncedMasterLoadResult<T> extends SyncMetadata { data: T; }`
       - `export interface LoadSyncedMasterOptions<T> { tableName: SyncMasterTable; fetcher: () => Promise<T>; forceRefresh?: boolean; prefetchedVersions?: SyncVersionsResponse | null; }`
       - Internal `MasterCacheEntry<T> = { tableName: SyncMasterTable; version: number; data: T; syncedAt: string; }`
    2. Implement safe IndexedDB wrapper + `memoryFallbackCache = new Map<SyncMasterTable, MasterCacheEntry<unknown>>()`:
       - On read (`readCacheEntry(tableName)`): try IndexedDB `objectStore(MASTER_SYNC_STORE_NAME).get(tableName)` first when `globalThis.indexedDB` exists; on error/unavailable, fallback to `memoryFallbackCache.get(tableName)`. Keep `memoryFallbackCache` updated alongside IndexedDB writes so synchronous/Node fallback works seamlessly.
       - On write (`writeCacheEntry(entry)`): always set `memoryFallbackCache.set(entry.tableName, entry)` and write to IndexedDB (`put(entry)`) in `try/catch` (non-throwing if private mode/quota error).
       - On delete (`invalidateMasterCache(tableName)`): delete from `memoryFallbackCache` and IndexedDB `delete(tableName)` (non-throwing).
       - On clear (`clearAllMasterSyncCache()`): clear `memoryFallbackCache`, clear `inFlightVersionRequests`, and clear IndexedDB objectStore `clear()` (non-throwing).
    3. Implement `getServerSyncVersions(tables: SyncMasterTable[]): Promise<SyncVersionsResponse | null>` with in-flight deduplication:
       - Normalize `tables` by deduplicating and sorting (`['anggota', 'deposit_types']`). If empty, return `{ versions: {}, updatedAt: {} }`.
       - Check `inFlightVersionRequests`: first exact canonical key match, and also check if any existing in-flight request's sorted table list is a **superset** of the requested `tables` (if so, await that promise!).
       - CRITICAL COMPATIBILITY DETAIL: Call `globalThis.fetch('/api/sync/versions?tables=' + encodeURIComponent(canonicalKey), { method: 'GET', credentials: 'include', cache: 'no-store' })` directly (NOT `apiFetch`), so existing service unit tests (`memberService.test.ts`, `depositManagementService.test.ts`, `loanService.test.ts`) that mock `apiFetch` via `.mockResolvedValueOnce(...)` do NOT have their queued mock responses consumed by `/api/sync/versions`!
       - Also handle `SESSION_REPLACED` gracefully: if `response.status === 401` and JSON has `code === SESSION_REPLACED_CODE` and `typeof window !== 'undefined'`, dispatch `new CustomEvent(SESSION_REPLACED_EVENT, { detail: { message } })` (using constants from `../lib/apiClient`) and return `null`.
       - Wrap the entire `fetch` + JSON parse in `try/catch`: if `typeof fetch !== 'function'`, `!response.ok`, or `parsed?.versions` is missing/not an object, return `null` (fail-open, never throw). Clean up `inFlightVersionRequests` in `finally`.
    4. Export helper `getCachedMasterIfFresh<T>(tableName: SyncMasterTable, serverVersion: number): Promise<SyncedMasterLoadResult<T> | null>` (used by read-only filtered consumers like `getActiveLoanTypes` so they can hit a warm full-table cache with 0 D1 queries without ever writing partial rows to `'loan_types'`!).
    5. Implement `loadSyncedMasterData<T>(options: LoadSyncedMasterOptions<T>): Promise<SyncedMasterLoadResult<T>>`:
       - Resolve `serverVersion`: use `options.prefetchedVersions?.versions?.[tableName]` if finite non-negative number; otherwise call `await getServerSyncVersions([tableName])` and extract `versions[tableName]`.
       - If `serverVersion` is not a valid finite number (`>= 0`): **fail-open** immediately! Call `const data = await fetcher();` and return `{ data, version: 0, source: 'network', syncedAt: new Date().toISOString() }`.
       - If `!options.forceRefresh`: check `await readCacheEntry<T>(tableName)`. If `cached && cached.version === serverVersion && cached.data !== undefined`, return `{ data: cached.data, version: cached.version, source: 'cache', syncedAt: cached.syncedAt }` with **0 calls** to `fetcher()`.
       - Otherwise call `const data = await fetcher();`, persist `{ tableName, version: serverVersion, data, syncedAt }` via `writeCacheEntry`, and return `{ data, version: serverVersion, source: 'network', syncedAt }`.

    AVOID: Routing `getServerSyncVersions` through `apiFetch` (would break `mockResolvedValueOnce` expectations in `memberService.test.ts`, `loanService.test.ts`, etc.) or throwing when `/api/sync/versions` fails.
    AVOID: Adding any npm dependencies like `idb` or `fake-indexeddb`.
    USE: Native `globalThis.indexedDB`, `globalThis.fetch` with `credentials: 'include'` & `cache: 'no-store'`, and safe fail-open fallback.
  </action>
  <verify>
    npm run typecheck
  </verify>
  <done>
    `src/utils/masterSyncCache.ts` compiles cleanly under `npm run typecheck` with all required exports (`getServerSyncVersions`, `loadSyncedMasterData`, `getCachedMasterIfFresh`, `invalidateMasterCache`, `clearAllMasterSyncCache`, `SyncMasterTable`, `SyncVersionsResponse`, `SyncedMasterLoadResult`).
  </done>
</task>

<task type="auto">
  <name>Create `src/utils/masterSyncCache.test.ts` covering cache hits, version bumps, dedup, fail-open, IndexedDB & purge</name>
  <files>
    src/utils/masterSyncCache.test.ts
  </files>
  <action>
    Create `src/utils/masterSyncCache.test.ts` testing every cache lifecycle scenario in Vitest (both in-memory fallback path and mocked `globalThis.indexedDB` path).

    Steps:
    1. Reset `await clearAllMasterSyncCache()` and `vi.unstubAllGlobals()` in `beforeEach`/`afterEach`.
    2. Test cold cache -> invokes `fetcher()` once, returns `source: 'network'`, `version: 1`, persists data.
    3. Test warm cache with matching server version (`v1`) -> returns cached data, `source: 'cache'`, `version: 1`, and `expect(fetcher).not.toHaveBeenCalled()`.
    4. Test server version bump (`v1` -> `v2`) -> invalidates stale entry, invokes `fetcher()`, stores `v2`, returns `source: 'network'`, `version: 2`.
    5. Test `forceRefresh: true` when cache is already at `v2` -> invokes `fetcher()` again and returns `source: 'network'`.
    6. Test in-flight deduplication -> two concurrent `getServerSyncVersions(['deposit_types', 'loan_types'])` (plus a concurrent subset `getServerSyncVersions(['deposit_types'])`) trigger strictly **1** `fetch` call.
    7. Test fail-open when `fetch` rejects, returns HTTP 500, or returns `{}` -> `loadSyncedMasterData` invokes `fetcher()` directly and returns `{ data, version: 0, source: 'network' }` without throwing.
    8. Test `invalidateMasterCache('anggota')` removes only `'anggota'` while keeping `'deposit_types'`, and `clearAllMasterSyncCache()` purges ALL cached tables so the next load calls `fetcher()`.
    9. Test mocked `globalThis.indexedDB` objectStore path (simulating `open`, `onupgradeneeded`, `transaction`, `objectStore`, `get`, `put`, `delete`, `clear`) AND graceful fallback when `indexedDB.open` triggers `onerror`.

    AVOID: Adding `fake-indexeddb` to `package.json`.
    USE: Lightweight `vi.stubGlobal('fetch', ...)` and a clean mock `IDBFactory` object inside `masterSyncCache.test.ts`.
  </action>
  <verify>
    npx vitest run src/utils/masterSyncCache.test.ts
  </verify>
  <done>
    All tests in `src/utils/masterSyncCache.test.ts` pass with 0 errors and verify cold fetch, cache hit, version bump, forceRefresh, deduplication, fail-open, IndexedDB persistence, and full purge.
  </done>
</task>

<task type="auto">
  <name>Hook `clearAllMasterSyncCache()` into `src/contexts/AuthContext.tsx` and add `src/contexts/AuthContext.test.tsx`</name>
  <files>
    src/contexts/AuthContext.tsx
    src/contexts/AuthContext.test.tsx
  </files>
  <action>
    Wire `clearAllMasterSyncCache()` from `../utils/masterSyncCache` into all logout, session-invalidation, and account-switch code paths in `src/contexts/AuthContext.tsx` and write unit tests in `src/contexts/AuthContext.test.tsx`.

    Steps:
    1. In `src/contexts/AuthContext.tsx`:
       - Import `{ clearAllMasterSyncCache } from '../utils/masterSyncCache';`.
       - Hook `clearAllMasterSyncCache` into all 5 boundaries identified in `RESEARCH.md` Section 4:
         a) `logout()` `finally` block (lines 243-248): `await clearAllMasterSyncCache().catch(() => {});` before `setUser(null);`.
         b) `handleSessionReplaced` listener (lines 136-142): `void clearAllMasterSyncCache().catch(() => {});` alongside `setUser(null);`.
         c) `verifyActiveSession()` when `!isValid` (lines 163-166): `await clearAllMasterSyncCache().catch(() => {});` alongside `setUser(null);`.
         d) `refreshUser()` when `!data?.user` or `catch` (lines 83-91) and `bootstrapSession()` when `!data?.user` or `catch` (lines 108-117): `void clearAllMasterSyncCache().catch(() => {});` alongside `setUser(null);`.
         e) `login()` (lines 215-220) and `setupAdmin()` (lines 228-233): `await clearAllMasterSyncCache().catch(() => {});` right before `setUser(normalized);` so switching accounts always starts with a clean cache.
    2. Create `src/contexts/AuthContext.test.tsx`:
       - Because Vitest runs in Node without `jsdom`, create a lightweight `vi.mock('react', ...)` hook/effect harness (similar to `ManajemenAnggota.test.tsx`'s `hookHarness`, plus collecting `useEffect` callbacks and reading `createContext` / `useCallback` / `useMemo`) AND stub `window` event listeners (`addEventListener` / `removeEventListener`) so `AuthProvider` can be invoked directly to capture `AuthContextValue`.
       - Test that:
         1) `logout()` calls `/api/auth/logout` AND calls `clearAllMasterSyncCache()` even if `/api/auth/logout` throws.
         2) Dispatching `SESSION_REPLACED_EVENT` triggers `clearAllMasterSyncCache()` and clears `user`.
         3) `verifyActiveSession()` receiving invalid heartbeat (`false`) calls `clearAllMasterSyncCache()`.
         4) `refreshUser()` returning null/401 calls `clearAllMasterSyncCache()`.
         5) `login()` calls `clearAllMasterSyncCache()` before setting the new user.

    AVOID: Leaving stale PII in IndexedDB if `/api/auth/logout` network request fails (`logout()` must call `clearAllMasterSyncCache()` inside `finally`).
    USE: Safe `.catch(() => {})` around `clearAllMasterSyncCache()` so auth state transitions (`setUser(null)`) can never be blocked by IndexedDB errors.
  </action>
  <verify>
    npx vitest run src/contexts/AuthContext.test.tsx src/lib/apiClient.test.ts
    npm run typecheck
  </verify>
  <done>
    `src/contexts/AuthContext.test.tsx` and `src/lib/apiClient.test.ts` pass 100%, and `npm run typecheck` exits 0.
  </done>
</task>

</tasks>

<verification>
After all tasks, verify:
- [ ] `src/utils/masterSyncCache.ts` implements IndexedDB (`siskop_master_cache_v1` / `master_tables`), in-memory `Map` fallback, deduplication, fail-open, `invalidateMasterCache`, and `clearAllMasterSyncCache`.
- [ ] `src/contexts/AuthContext.tsx` calls `clearAllMasterSyncCache()` on logout, session replacement, invalid heartbeat, null session check, and account switch.
- [ ] `npx vitest run src/utils/masterSyncCache.test.ts src/contexts/AuthContext.test.tsx src/lib/apiClient.test.ts` and `npm run typecheck` exit 0.
</verification>

<success_criteria>
- [ ] All 3 tasks verified passing
- [ ] Must-haves confirmed
- [ ] No regressions in tests
</success_criteria>
