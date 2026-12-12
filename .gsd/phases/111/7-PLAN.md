---
phase: 111
plan: 7
wave: 4
gap_closure: false
depends_on: ["2", "3", "5", "6"]
files_modified:
  - src/pages/admin/ManajemenAnggota.tsx
  - src/pages/admin/ManajemenAnggota.test.tsx
  - src/pages/admin/ManajemenProdukSimpanPinjam.tsx
  - src/pages/admin/ManajemenProdukSimpanPinjam.test.tsx
autonomous: true
must_haves:
  truths:
    - "`/admin/anggota` (`src/pages/admin/ManajemenAnggota.tsx`) calls `getServerSyncVersions(['anggota', 'deposit_types', 'loan_types'])` once per `loadData`, renders a compact sync status badge (`Cache Lokal v{version}` / `Tersinkron Online v{version}`) + manual **Sinkronkan Ulang** (`RefreshCw`) button, reloads with `forceRefresh: true` after every write action, and avoids `useCallback` to remain 100% compatible with `ManajemenAnggota.test.tsx` `hookHarness`."
    - "`/admin/master-simpan-pinjam` (`src/pages/admin/ManajemenProdukSimpanPinjam.tsx`) issues strictly 1 combined `getServerSyncVersions(['deposit_types', 'loan_types'])` check in `fetchData`, renders a compact sync status badge (`Cache Lokal v{version}` / `Tersinkron Online v{version}`) + manual **Sinkronkan Ulang** (`RefreshCw`) button, and reloads with `forceRefresh: true` after every create/edit/delete/bulk-import/deactivate action."
    - "All verification gates pass cleanly after final edits: `npm run typecheck`, `npm run typecheck:functions`, `npx vitest run`, `npm run build`, local D1 migration check, and static D1 audit (zero `INSERT OR REPLACE` in `functions/` or `migrations/`, zero writes in `/api/sync/versions` or `_middleware.ts`)."
  artifacts:
    - path: src/pages/admin/ManajemenAnggota.tsx
      provides: "IndexedDB sync integration, sync status badge, manual Sinkronkan Ulang button, and forceRefresh post-write reloads on `/admin/anggota`"
    - path: src/pages/admin/ManajemenAnggota.test.tsx
      provides: "UI regression + sync badge / Sinkronkan Ulang button tests for `/admin/anggota`"
    - path: src/pages/admin/ManajemenProdukSimpanPinjam.tsx
      provides: "Combined 2-table version check, sync status badge, manual Sinkronkan Ulang button, and forceRefresh post-write reloads on `/admin/master-simpan-pinjam`"
    - path: src/pages/admin/ManajemenProdukSimpanPinjam.test.tsx
      provides: "UI tests verifying sync badge (`Cache Lokal v...` / `Tersinkron Online v...`) and Sinkronkan Ulang button on `/admin/master-simpan-pinjam`"
  key_links:
    - from: src/pages/admin/ManajemenAnggota.tsx
      to: src/utils/masterSyncCache.ts
      via: "getServerSyncVersions(['anggota', 'deposit_types', 'loan_types']) passed as prefetchedVersions into fetchAllAnggotaPaged / getActiveLoanTypes / loadSavingsRateConfig"
    - from: src/pages/admin/ManajemenProdukSimpanPinjam.tsx
      to: src/utils/masterSyncCache.ts
      via: "Single combined getServerSyncVersions(['deposit_types', 'loan_types']) passed into getDepositTypes & getLoanTypes"
---

# Plan 111.7: Integrate Sync UI Badges & Manual Resync on `/admin/anggota` & `/admin/master-simpan-pinjam` + Full Verification

<objective>
Wire version-synced master loading, compact sync status badges (`Cache Lokal v{version}` / `Tersinkron Online v{version}`), manual **Sinkronkan Ulang** (`RefreshCw`) controls, and `forceRefresh: true` post-write reloads into `/admin/anggota` (`ManajemenAnggota.tsx`) and `/admin/master-simpan-pinjam` (`ManajemenProdukSimpanPinjam.tsx`), then run full end-to-end verification across TypeScript, Vitest, Vite build, and Cloudflare D1 static audits.

Purpose: Deliver visible, transparent local-cache sync status and one-click forced resynchronization to cooperative admins while confirming zero regressions across the entire application.
Output: Updated `ManajemenAnggota.tsx`, `ManajemenAnggota.test.tsx`, `ManajemenProdukSimpanPinjam.tsx`, and `ManajemenProdukSimpanPinjam.test.tsx`, backed by passing typechecks, full Vitest suite, Vite production build, and static D1 checks.
</objective>

<context>
Load for context:
- `.gsd/SPEC.md`
- `.gsd/phases/111/RESEARCH.md` (Sections 5 & 6)
- `.agents/skills/cloudflare-d1-efficiency/SKILL.md`
- `src/utils/masterSyncCache.ts`
- `src/services/memberService.ts`
- `src/services/depositManagementService.ts`
- `src/services/koperasiService.ts`
- `src/pages/admin/ManajemenAnggota.tsx`
- `src/pages/admin/ManajemenAnggota.test.tsx`
- `src/pages/admin/ManajemenProdukSimpanPinjam.tsx`
- `src/pages/admin/ManajemenProdukSimpanPinjam.test.tsx`
</context>

<tasks>

<task type="auto">
  <name>Integrate sync cache status badge, Sinkronkan Ulang button, and post-write forceRefresh into `/admin/anggota` (`ManajemenAnggota.tsx`)</name>
  <files>
    src/pages/admin/ManajemenAnggota.tsx
    src/pages/admin/ManajemenAnggota.test.tsx
  </files>
  <action>
    Update `src/pages/admin/ManajemenAnggota.tsx` and add UI sync coverage in `src/pages/admin/ManajemenAnggota.test.tsx`.

    Steps:
    1. In `src/pages/admin/ManajemenAnggota.tsx`:
       - Import `RefreshCw` from `lucide-react` and `{ getServerSyncVersions, type SyncMetadata } from '../../utils/masterSyncCache'`.
       - Add optional `initialSyncStatus?: SyncMetadata | null;` to `ManajemenAnggotaProps` (default `null`) for clean deterministic SSR testing.
       - Add state using `useState` ONLY (CRITICAL: do NOT import or call `useCallback`, because `ManajemenAnggota.test.tsx`'s `hookHarness` only mocks `useState`, `useEffect`, `useRef`, and `useMemo` — calling `useCallback` during `hookHarness` execution throws Invalid Hook Call!):
         - `const [syncStatus, setSyncStatus] = useState<SyncMetadata | null>(initialSyncStatus ?? null);`
         - `const [isManualSyncing, setIsManualSyncing] = useState(false);`
       - Update `loadData(forceRefresh = false)` (and `const fetchMembers = (forceRefresh = false) => loadData(forceRefresh);`):
         - If `forceRefresh`, set `setIsManualSyncing(true)` (keeping existing `setLoading(true)` on cold load).
         - Call `const prefetchedVersions = await getServerSyncVersions(['anggota', 'deposit_types', 'loan_types']);` once.
         - Pass `{ forceRefresh, prefetchedVersions, onSyncMeta: (meta) => setSyncStatus(meta) }` to `fetchAllAnggotaPaged(...)`.
         - Pass `{ forceRefresh, prefetchedVersions }` to `getActiveLoanTypes(...)`.
         - Pass `loadSavingsRateConfig(true, { useSyncedDepositTypes: true, forceDepositTypesRefresh: forceRefresh, prefetchedVersions })`.
         - Reset `setIsManualSyncing(false)` in `finally`.
       - Update ALL write-reload call sites to pass `true` (`loadData(true)` / `fetchMembers(true)`):
         `handleSubmit` (line 568), `handleImportConfirm` (line 677), `handleConfirmReset` (line 701), `handleMemberImportConfirm` (line 846), `handleSaveInitialSavings` (line 989), `handleSaveInitialLoans` (line 1147), and modal `onSuccess` callbacks (`MemberLebaranRateModal` line 1836, `BulkLebaranRateImportModal` line 1842, `BatchUpdateSatkerModal` line 1849, `MemberSuspensionModal` line 1857).
       - In the header block (lines 1177-1180), convert to a responsive flex row (`flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3`) and render on the right side:
         - Compact sync status badge (when `syncStatus` is non-null):
           - `syncStatus.source === 'cache'` -> emerald/teal pill `Cache Lokal v{syncStatus.version}` (`data-testid="sync-status-badge"`)
           - `syncStatus.source === 'network'` -> sky/blue pill `Tersinkron Online v{syncStatus.version}` (`data-testid="sync-status-badge"`)
         - Manual **Sinkronkan Ulang** button (`type="button"`, `onClick={() => void loadData(true)}`, `disabled={loading || isManualSyncing}`, `data-testid="manual-resync-button"`) with `<RefreshCw className={...} />` (`animate-spin` while syncing) + text `Sinkronkan Ulang`.
    2. In `src/pages/admin/ManajemenAnggota.test.tsx`:
       - Add tests verifying `Sinkronkan Ulang` button always renders in the header, `initialSyncStatus={{ version: 3, source: 'cache', syncedAt: '...' }}` renders `Cache Lokal v3`, and `initialSyncStatus={{ version: 4, source: 'network', syncedAt: '...' }}` renders `Tersinkron Online v4`.

    AVOID: Adding `useCallback` to `ManajemenAnggota.tsx` (breaks `hookHarness` in `ManajemenAnggota.test.tsx:905`) or calling `loadData()` without `true` after write operations.
    USE: Plain `async function loadData(forceRefresh = false)` + `useState` and single combined `getServerSyncVersions(['anggota', 'deposit_types', 'loan_types'])`.
  </action>
  <verify>
    npx vitest run src/pages/admin/ManajemenAnggota.test.tsx
    npm run typecheck
  </verify>
  <done>
    All tests in `src/pages/admin/ManajemenAnggota.test.tsx` (existing + new sync badge/button tests) pass 100%, and `npm run typecheck` exits 0.
  </done>
</task>

<task type="auto">
  <name>Integrate combined sync check, status badge, Sinkronkan Ulang button, and post-write forceRefresh into `/admin/master-simpan-pinjam` (`ManajemenProdukSimpanPinjam.tsx`)</name>
  <files>
    src/pages/admin/ManajemenProdukSimpanPinjam.tsx
    src/pages/admin/ManajemenProdukSimpanPinjam.test.tsx
  </files>
  <action>
    Update `src/pages/admin/ManajemenProdukSimpanPinjam.tsx` and extend `src/pages/admin/ManajemenProdukSimpanPinjam.test.tsx`.

    Steps:
    1. In `src/pages/admin/ManajemenProdukSimpanPinjam.tsx`:
       - Import `RefreshCw` from `lucide-react` and `{ getServerSyncVersions, type SyncMetadata } from '../../utils/masterSyncCache'`.
       - Export helper `export async function loadMasterSimpanPinjamData(options?: { forceRefresh?: boolean })`:
         - Calls **strictly 1** combined version check: `const prefetchedVersions = await getServerSyncVersions(['deposit_types', 'loan_types']);`.
         - Captures `depositSyncMeta: SyncMetadata | null = null` and `loanSyncMeta: SyncMetadata | null = null`.
         - Runs `const [depositTypes, loanTypes] = await Promise.all([getDepositTypes({ forceRefresh: options?.forceRefresh, prefetchedVersions, onSyncMeta: (m) => { depositSyncMeta = m; } }), getLoanTypes({ forceRefresh: options?.forceRefresh, prefetchedVersions, onSyncMeta: (m) => { loanSyncMeta = m; } })]);`.
         - Returns `{ depositTypes, loanTypes, depositSyncMeta, loanSyncMeta }`.
       - Add optional `initialSyncStatus?: SyncMetadata | null;` to `ManajemenProdukSimpanPinjamProps` (default `null`).
       - Add states:
         - `const [syncMetaByTab, setSyncMetaByTab] = useState<{ deposit: SyncMetadata | null; loan: SyncMetadata | null }>({ deposit: initialSyncStatus ?? null, loan: initialSyncStatus ?? null });`
         - `const [isManualSyncing, setIsManualSyncing] = useState(false);`
       - Update `fetchData = async (forceRefresh = false) => { ... }` to call `loadMasterSimpanPinjamData({ forceRefresh })`, update `depositTypes`, `loanTypes`, and `syncMetaByTab`, keeping header mounted during manual resync (`if (forceRefresh) setIsManualSyncing(true); else if (depositTypes.length === 0 && loanTypes.length === 0) setLoading(true);`), and resetting loading/syncing states in `finally`.
       - Derive `const activeSyncMeta = activeTab === 'pinjaman' ? (syncMetaByTab.loan ?? syncMetaByTab.deposit) : (syncMetaByTab.deposit ?? syncMetaByTab.loan);`.
       - Update ALL post-write reloads to pass `true`:
         `handleSaveDeposit` (line 156: `await fetchData(true)`), `handleDeleteDeposit` (line 173: `await fetchData(true)`), `handleExecuteDepositImport` (line 248: `await fetchData(true)`), `handleSaveLoan` (line 326: `await fetchData(true)`), `handleDeleteLoan` (lines 347 & 378: `await fetchData(true)`), and `handleExecuteLoanImport` (line 458: `await fetchData(true)`).
       - In the page header (`lines 473-476`), render a responsive flex row (`flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3`) containing the title/subtitle on the left and on the right:
         - Compact sync status badge (`data-testid="sync-status-badge"` when `activeSyncMeta` is present): `Cache Lokal v{activeSyncMeta.version}` (emerald pill when `source === 'cache'`) or `Tersinkron Online v{activeSyncMeta.version}` (sky/blue pill when `source === 'network'`).
         - Manual **Sinkronkan Ulang** button (`type="button"`, `onClick={() => void fetchData(true)}`, `disabled={loading || isManualSyncing}`, `data-testid="manual-resync-button"`) with `<RefreshCw />` icon (`animate-spin` while `isManualSyncing`).
    2. In `src/pages/admin/ManajemenProdukSimpanPinjam.test.tsx`:
       - Add SSR tests verifying `Sinkronkan Ulang` button renders, `initialSyncStatus={{ version: 2, source: 'cache', syncedAt: '...' }}` renders `Cache Lokal v2`, and `initialSyncStatus={{ version: 5, source: 'network', syncedAt: '...' }}` renders `Tersinkron Online v5`.
       - Add unit test calling `loadMasterSimpanPinjamData()` with stubbed `globalThis.fetch` and mocked `/api/deposits/types`, `/api/deposits/rates`, `/api/loans/products` verifying strictly **1** request to `/api/sync/versions?tables=deposit_types,loan_types`, 0 redundant master table requests on subsequent cache-hit call, and fresh fetch on `{ forceRefresh: true }`.

    AVOID: Issuing 2 separate `/api/sync/versions` requests on `/admin/master-simpan-pinjam` mount or calling `fetchData()` without `true` after mutations.
    USE: Single `getServerSyncVersions(['deposit_types', 'loan_types'])` passed as `prefetchedVersions` to both `getDepositTypes` and `getLoanTypes`.
  </action>
  <verify>
    npx vitest run src/pages/admin/ManajemenProdukSimpanPinjam.test.tsx
    npm run typecheck
  </verify>
  <done>
    All tests in `src/pages/admin/ManajemenProdukSimpanPinjam.test.tsx` pass 100% and `npm run typecheck` exits 0.
  </done>
</task>

<task type="auto">
  <name>Run full verification suite (typechecks, full Vitest, Vite build, local D1 check & static audits)</name>
  <files>
    src/pages/admin/ManajemenAnggota.tsx
    src/pages/admin/ManajemenProdukSimpanPinjam.tsx
  </files>
  <action>
    Execute all final verification commands across backend, frontend, build, local D1, and static efficiency audits using PowerShell-safe sequential commands (no `&&` or `||`).

    Steps:
    1. Run `npm run typecheck` and `npm run typecheck:functions` -> verify both exit 0.
    2. Run the full test suite `npx vitest run` -> verify 100% pass with 0 failures or skipped regressions.
    3. Run `npm run build` -> verify Vite production bundle exits 0.
    4. Run `npx wrangler d1 migrations list siskop-db --local` and inspect `sync_versions` table locally -> verify `0014_create_sync_versions.sql` is applied locally (never `--remote`).
    5. Run PowerShell static audit checks across `functions/` and `migrations/`:
       - Confirm zero `INSERT OR REPLACE` in production `.ts` / `.sql` files (`functions/`, `migrations/`).
       - Confirm zero DB writes in `functions/api/sync/versions.ts` and `functions/api/_middleware.ts`.
       - Confirm zero `audit_logs` writes in `functions/lib/syncVersion.ts`, `functions/api/sync/versions.ts`, `functions/api/members/batch.ts`, or `functions/api/members/migrate.ts`.

    AVOID: Using `&&` or `||` in PowerShell verification commands or applying migrations to `--remote`.
    USE: Individual PowerShell-safe commands checking `$LASTEXITCODE` after each step.
  </action>
  <verify>
    npm run typecheck
    npm run typecheck:functions
    npx vitest run
    npm run build
    npx wrangler d1 migrations list siskop-db --local
    Get-ChildItem -Path functions, migrations -Recurse -File | Where-Object { $_.Extension -match '\.(ts|sql)$' -and $_.Name -notmatch '\.test\.ts$' } | Select-String -Pattern 'INSERT\s+OR\s+REPLACE'
  </verify>
  <done>
    `npm run typecheck`, `npm run typecheck:functions`, `npx vitest run`, `npm run build`, and `wrangler d1 migrations list siskop-db --local` all exit 0 with zero pending local migrations and zero `INSERT OR REPLACE` hits in production code.
  </done>
</task>

</tasks>

<verification>
After all tasks, verify:
- [ ] Both `/admin/anggota` and `/admin/master-simpan-pinjam` display compact sync status badges (`Cache Lokal v{version}` / `Tersinkron Online v{version}`) and working manual **Sinkronkan Ulang** buttons.
- [ ] All post-write reloads on both pages pass `forceRefresh: true` and `/admin/master-simpan-pinjam` issues strictly 1 combined `/api/sync/versions?tables=deposit_types,loan_types` request.
- [ ] `npm run typecheck`, `npm run typecheck:functions`, `npx vitest run`, `npm run build`, and D1 static/local-migration checks all pass cleanly.
</verification>

<success_criteria>
- [ ] All 3 tasks verified passing
- [ ] Must-haves confirmed
- [ ] No regressions in tests
</success_criteria>
