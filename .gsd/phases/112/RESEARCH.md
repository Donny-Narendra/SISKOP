# Phase 112 Research: Transaction Counter Master-Data Sync & Member Selector Audit

## Question 1: `loadSyncedMasterData` for `'anggota'`, `/api/members` Schema, and Active Status Values

### 1.1 Implementation & Exports
- **`src/utils/masterSyncCache.ts`**:
  - Supported tables: `export type SyncMasterTable = 'anggota' | 'deposit_types' | 'loan_types'` (`src/utils/masterSyncCache.ts:7`).
  - `loadSyncedMasterData<T>(options)` (`src/utils/masterSyncCache.ts:404-457`) accepts `{ tableName, fetcher, forceRefresh?, prefetchedVersions? }`. It verifies the server dirty-flag version via `getServerSyncVersions([tableName])` (`GET /api/sync/versions?tables=...`, using `globalThis.fetch` directly, not `apiFetch` — `src/utils/masterSyncCache.ts:247-373`), compares against IndexedDB (`siskop_master_cache_v1` / `master_tables`) with in-memory fallback, returns `{ data, version, source: 'cache' | 'network', syncedAt }`, and fails open to `fetcher()` when server versions are unavailable (`src/utils/masterSyncCache.ts:420-428`).
  - Also exports `getCachedMasterIfFresh<T>(tableName, serverVersion)` (`src/utils/masterSyncCache.ts:379-398`), `invalidateMasterCache(tableName)` (`src/utils/masterSyncCache.ts:462-471`), and `clearAllMasterSyncCache()` (`src/utils/masterSyncCache.ts:476-489`).
- **`src/services/memberService.ts`**:
  - `fetchAllAnggotaPaged(options?: MasterFetchOptions)` (`src/services/memberService.ts:204-220`) wraps `loadSyncedMasterData<Anggota[]>({ tableName: 'anggota', forceRefresh: options?.forceRefresh, prefetchedVersions: options?.prefetchedVersions, fetcher: () => apiFetch('/api/members', { method: 'GET' }) })` and invokes `options?.onSyncMeta?.(...)`.
  - Aliases: `export const fetchAnggota = fetchAllAnggotaPaged` (`src/services/memberService.ts:222`) and `export async function getAnggota(options?: MasterFetchOptions)` (`src/services/memberService.ts:224-226`).
  - All member write mutations (`createMember`, `addAnggota`, `updateAnggota`, `updateMemberSuspensionStatus`, `deleteAnggota`, `importMembersChunked`, `resetAllMembersData`) call `await invalidateMasterCache('anggota')` (`src/services/memberService.ts:149,234,267,302,309,524,1135`).
  - **Note on `getActiveMembersForLoan()`**: `src/services/memberService.ts:609-620` still calls `apiFetch('/api/members?status=ACTIVE')` directly without `loadSyncedMasterData` (not used by `PengajuanPinjaman.tsx`, which already uses `getAnggota()`).
- **`src/services/koperasiService.ts`**:
  - Re-exports everything from `./memberService` via `export * from './memberService'` (`src/services/koperasiService.ts:14`), exposing `getAnggota`, `fetchAnggota`, `fetchAllAnggotaPaged`, `MasterFetchOptions`, and `Anggota`.
  - `batchUpdateMemberSatker` invalidates `'anggota'` cache on success (`src/services/koperasiService.ts:146`).
  - `getLoanTypes(options?)` (`src/services/koperasiService.ts:507-541`) wraps `loadSyncedMasterData<LoanType[]>({ tableName: 'loan_types', ... })`.

### 1.2 Exact Columns Returned by `GET /api/members` & Stored in `'anggota'` Cache
From `functions/api/members/index.ts:8-30` (`MemberRow`) and `functions/api/members/index.ts:141-156` (`SELECT ... FROM anggota ORDER BY nama ASC, created_at ASC`):
- `id` (`string`)
- `nomor_referensi` (`string | null`)
- `nrp` (`string`)
- `nama` (`string`)
- `satker` (`string | null`)
- `tanggal_lahir` (`string | null`)
- `status` (`string`) — legacy status (`'aktif'` / `'nonaktif'`)
- `membership_status` (`string`) — canonical status (`'ACTIVE' | 'SUSPENDED' | 'PENDING_RESIGNED' | 'READY_TO_RESIGN' | 'RESIGNED' | 'BLOCKED'`)
- `tgl_awal_anggota`, `tgl_keluar_anggota`, `joined_at`, `suspended_at`, `suspension_reason`
- `master_thp` (`number`), `take_home_pay` (`number`), `angsuran_lain_lain` (`number`) — note: D1 returns `master_thp` and `take_home_pay` (not `gaji_pokok`; `extractMemberTHP` in `src/services/memberService.ts:586-604` checks `master_thp`, `take_home_pay`, `gaji_pokok`, `base_salary`, `salary` in order).
- `bank_account_number` (`string | null`), `bank_name` (`string | null`)
- `user_id`, `created_at`, `updated_at`

Frontend `Anggota` interface (`src/services/memberService.ts:39-55`) declares `id`, `nomor_referensi`, `nrp`, `nama`, `satker`, `tanggal_lahir`, `status`, `membership_status`, `suspended_at`, `suspension_reason`, `master_thp`, `take_home_pay`, `bank_account_number`, `bank_name`, `created_at` (note: runtime objects cached from `/api/members` also carry `angsuran_lain_lain`, `tgl_awal_anggota`, etc.).

### 1.3 Active Status Values & Case Sensitivity
- **D1 backend (`functions/api/members/index.ts:32-54`)**:
  - `VALID_MEMBERSHIP_STATUSES`: `'ACTIVE'`, `'SUSPENDED'`, `'PENDING_RESIGNED'`, `'READY_TO_RESIGN'`, `'RESIGNED'`, `'BLOCKED'` (uppercase).
  - Legacy `status` column is normalized to lowercase `'aktif'` (when `membership_status === 'ACTIVE'` or raw is `'aktif'`/`'active'`) or `'nonaktif'` (`functions/api/members/index.ts:47-54`).
  - `GET /api/members?status=...` checks `membership_status = UPPER(?)` if it's in `VALID_MEMBERSHIP_STATUSES`, else `LOWER(status) = LOWER(?)` (`functions/api/members/index.ts:74-83`).
- **Frontend filtering across counters**:
  - **POS (`src/pages/pos/index.tsx:297-302`)**: `(m.status || 'aktif').toLowerCase() === 'aktif' && (m.membership_status || 'ACTIVE').toUpperCase() === 'ACTIVE'`.
  - **Setoran (`src/pages/admin/SetoranPage.tsx:154-158`)**: `(m.status || 'aktif').toLowerCase() === 'aktif' && (m.membership_status || 'ACTIVE').toUpperCase() === 'ACTIVE'`.
  - **Penarikan Simpanan (`src/pages/admin/penarikan-simpanan/index.tsx:77-81`)**: `(!m.status || String(m.status).toLowerCase() === 'aktif') && (!m.membership_status || String(m.membership_status).toUpperCase() === 'ACTIVE')`.
  - **Pengajuan Pinjaman (`src/pages/admin/PengajuanPinjaman.tsx:112-143`)**: `isActiveApplicantMember(member)` — rejects any inactive value in `INACTIVE_MEMBER_STATUS_VALUES` (`NONAKTIF`, `INACTIVE`, `RESIGNED`, `KELUAR`, `SUSPENDED`, `PENDING_RESIGNED`, `READY_TO_RESIGN`, `BERHENTI`), and allows `'ACTIVE'` or `'AKTIF'` (case-insensitive) for both `membership_status` and `status` (note: does not explicitly list `'BLOCKED'` in the set, though `rawMembership !== 'ACTIVE' && rawMembership !== 'AKTIF'` at line 134 rejects `'BLOCKED'`).
  - **Safe shared predicate**: Checking both `(!m.status || ['aktif', 'active'].includes(String(m.status).trim().toLowerCase()))` and `(!m.membership_status || ['ACTIVE', 'AKTIF'].includes(String(m.membership_status).trim().toUpperCase()))` handles all D1 and legacy variants cleanly.

---

## Question 2: Route-to-Component Mapping in `src/App.tsx`

| Route | Guard | Imported Component | Actual Source File |
|---|---|---|---|
| `/admin/kasir` (plus `/pos`, `/kasir` redirects at `src/App.tsx:59-60`) | `ProtectedRoute requirePosAccess={true}` (`src/App.tsx:81-88`) | `POSPage` (`src/App.tsx:6`) | `src/pages/pos/index.tsx` |
| `/admin/setoran` | `ProtectedRoute` (`src/App.tsx:108-115`) | `TerimaSetoran` (`src/App.tsx:19`) | `src/pages/admin/TerimaSetoran.tsx:1` (1-line re-export of `src/pages/admin/SetoranPage.tsx`) |
| `/admin/penarikan-simpanan` | `ProtectedRoute` (`src/App.tsx:117-124`) | `PenarikanSimpanan` (`src/App.tsx:20`) | `src/pages/admin/penarikan-simpanan/index.tsx` |
| `/admin/pengajuan-pinjaman` | `ProtectedRoute` (`src/App.tsx:135-142`) | `PengajuanPinjaman` (`src/App.tsx:10`) | `src/pages/admin/PengajuanPinjaman.tsx` |

---

## Question 3: Member List Fetching, `filterAndRankMembers` Usage, and Manual `RefreshCw` Placement

| Counter | Current Member Fetch | Uses `loadSyncedMasterData('anggota')`? | Member Search / `filterAndRankMembers` Usage | Recommended `RefreshCw` Manual Refresh Placement |
|---|---|---|---|---|
| **1. POS (`/admin/kasir`)** | `src/pages/pos/index.tsx:296-315` calls `apiFetch('/api/members?status=aktif', { method: 'GET' })` directly on mount. | **NO — bypasses IndexedDB cache** (hits D1 full table scan on every POS load). Should switch to `getAnggota({ forceRefresh })` from `src/services/memberService.ts` (or `koperasiService.ts`). | `src/components/pos/SummaryPanel.tsx:81-87` renders `PosMemberSearch` (`src/components/pos/PosMemberSearch.tsx:108`). Uses custom `filterPosMembers(members, query, 15)` (`PosMemberSearch.tsx:37-87`) which searches `id`, `nomor_referensi`/`no_referensi` (with/without `REF-` prefix), `nrp`, `nama`, `satker` — does **not** use `filterAndRankMembers`. | Inside `SummaryPanel.tsx:67-76` header row ("Identitas Anggota Koperasi"), right next to the `Anggota / Non-Anggota` toggle (or passed as `onRefreshMembers` + `isRefreshingMembers` prop from `POSPage` -> `SummaryPanel`). |
| **2. Setoran (`/admin/setoran`)** | `src/pages/admin/SetoranPage.tsx:143-159` calls `getAnggota()` from `src/services/koperasiService.ts` on mount. | **YES** (via `getAnggota()`), but lacks `forceRefresh: true` manual reload handler for the member list. | Uses `filterAndRankMembers(members, effectiveQuery, 30)` in `useMemo` (`src/pages/admin/SetoranPage.tsx:186-192`). | In `SetoranPage.tsx:369-372`, inline on the right of the `"Cari & Pilih Anggota"` label row (using `flex items-center justify-between mb-1.5`), distinct from the existing `RefreshCw` button at `SetoranPage.tsx:503-518` which refreshes *bills* (`loadMemberBills`). |
| **3. Penarikan Simpanan (`/admin/penarikan-simpanan`)** | `src/pages/admin/penarikan-simpanan/index.tsx:70-94` calls `getAnggota()` from `src/services/koperasiService.ts` on mount. | **YES** (via `getAnggota()`), but lacks `forceRefresh: true` manual reload handler. | Uses `filterAndRankMembers(members, searchQuery, 20)` in `useMemo` (`src/pages/admin/penarikan-simpanan/index.tsx:118-121`). | Next to the search bar in `src/pages/admin/penarikan-simpanan/index.tsx:295-328` (wrap search bar in `flex items-center gap-2` with an icon-only `RefreshCw` button to the right of the input, matching `BulkLebaranTab.tsx:256` & `LebaranDatesTab.tsx:107`). |
| **4. Pengajuan Pinjaman (`/admin/pengajuan-pinjaman`)** | `src/pages/admin/PengajuanPinjaman.tsx:852-862` calls `getAnggota()` from `src/services/memberService.ts` on mount. | **YES** (via `getAnggota()`), but lacks `forceRefresh: true` manual reload handler. | Renders `MemberSelectAutosuggest` (`src/pages/admin/PengajuanPinjaman.tsx:1200-1205`), which calls `filterAndRankMembers(members, query, 20)` via `filterAndSortMemberSuggestions` (`src/components/common/MemberSelectAutosuggest.tsx:41-50,106-116`). | In `src/pages/admin/PengajuanPinjaman.tsx:1196-1199`, inline on the right of the `"Anggota Pemohon *"` label row (`flex items-center justify-between mb-1.5`) — clicking triggers `getAnggota({ forceRefresh: true })` (and optionally refreshes `loan_types` too). |

---

## Question 4: Per-Member Real-Time Financial Queries & `loan_types` Cache Reuse

All 4 counters perform live, uncached per-member D1 queries **only after 1 member is selected** — these MUST remain 100% real-time:

1. **POS (`/admin/kasir`)** — triggered on `selectedMember?.id` change (`src/pages/pos/index.tsx:337-360`):
   - `getMemberFinancials(selectedMember.id)` (`src/services/posCreditService.ts:9-28`) -> `GET /api/store-credit?mode=member-financials&member_id={id}`.
   - Backend (`functions/api/store-credit/index.ts:241-295`) live-queries `anggota` (`take_home_pay`), `member_deposits` + `deposit_types` (`BELANJA` balance & routine deposit total), `loan_schedules` + `loans` (current-month due installments), and `computeMemberUnpaidSummary` (unpaid store credit) to return `{ belanjaBalance, remainingCreditLimit, thpSafetyThreshold }`.

2. **Setoran (`/admin/setoran`)** — triggered on `selectedMember`, `selectedYear`, or `selectedMonth` change (`src/pages/admin/SetoranPage.tsx:194-229`):
   - `calculateMemberCumulativeBills(member, year, month)` (`src/services/setoranService.ts:296-415`) runs in parallel:
     - `GET /api/deposits?view=all&member_id={id}` (member deposit accounts, transactions, deposit types — `setoranService.ts:372-375`)
     - `getRateTiers(undefined, false)` (`setoranService.ts:376`)
     - `getActivePokokTariff()` (`setoranService.ts:377`)
     - `getMemberLebaranRates(memberId, true)` (`setoranService.ts:378`)
     - `GET /api/loans?member_id={id}&status=ACTIVE` (`setoranService.ts:379-382`)
   - *(Note: `SetoranPage` passes the `Anggota` object directly, so `setoranService.ts:326-337` skips `/api/members/{id}` and uses the passed object.)*

3. **Penarikan Simpanan (`/admin/penarikan-simpanan`)** — triggered in `handleSelectAnggota(anggota)` (`src/pages/admin/penarikan-simpanan/index.tsx:123-141`):
   - `getWithdrawableSavings(anggota.id)` (`src/services/withdrawal.service.ts:41-57`) -> `GET /api/deposits?view=accounts&member_id={id}`.
   - `getLockedSavings(anggota.id)` (`src/services/withdrawal.service.ts:59-79`) -> `GET /api/deposits?view=all&member_id={id}`.
   - After withdrawal submit (`index.tsx:220`), re-runs `getWithdrawableSavings(selectedAnggota.id)`.

4. **Pengajuan Pinjaman (`/admin/pengajuan-pinjaman`)** — triggered on `selectedAnggota` change (`src/pages/admin/PengajuanPinjaman.tsx:842-850`, `checkTHP` at `891-960`):
   - Parallel batch (`PengajuanPinjaman.tsx:896-903`):
     - `loadSavingsRateConfig()`
     - `getMemberLebaranRates(undefined, true)`
     - `loanService.getActiveLoansWithSchedulesByMember(memberId)` (`src/services/loanService.ts:941-972`) -> `GET /api/loans?member_id={id}&status=ACTIVE`, then `GET /api/loans/{loan.id}` per active loan for schedules (used for active same-type loan summary / top-up & remaining principal).
   - Followed by `loanService.getMemberTHP(memberId)` (`PengajuanPinjaman.tsx:944`, `src/services/loanService.ts:995-1015`):
     - `GET /api/members/{id}` (live fresh THP / `angsuran_lain_lain`)
     - `GET /api/loans?member_id={id}&status=ACTIVE`
     - `getActiveSavingsRateTiers(year, month)`
     - `loadSavingsRateConfig(false)`

### `loan_types` Sync Cache Reuse in `PengajuanPinjaman.tsx`
- `PengajuanPinjaman.tsx:833-840` calls `getActiveLoanTypes()` (`src/services/loanService.ts:384-444`).
- `getActiveLoanTypes` **already** checks `getServerSyncVersions(['loan_types'])` and `getCachedMasterIfFresh<LoanType[]>('loan_types', serverVersion)` (`src/services/loanService.ts:399-427`), returning `hit.data.filter(lt => Boolean(lt.is_active))` on cache HIT.
- **Important optimization opportunity**:
  1. On cache MISS, `getActiveLoanTypes` falls back to `GET /api/loans/products?active_only=true` **without** populating the `'loan_types'` cache (to avoid polluting the full-table cache with a filtered subset). By contrast, `loanService.getAllLoanTypes(options)` (`src/services/loanService.ts:864-887`) and `koperasiService.getLoanTypes(options)` (`src/services/koperasiService.ts:507-541`) both use `loadSyncedMasterData({ tableName: 'loan_types', ... })` which populates IndexedDB on miss.
  2. On mount in `PengajuanPinjaman.tsx:809-817`, `loadAnggota()` and `loadLoanTypes()` currently fire two separate `/api/sync/versions` requests (`tables=anggota` and `tables=loan_types`). Prefetching `getServerSyncVersions(['anggota', 'loan_types'])` once and passing `prefetchedVersions` to both `getAnggota({ prefetchedVersions })` and `loanService.getAllLoanTypes({ prefetchedVersions })` (filtered by `is_active`, or `getActiveLoanTypes({ prefetchedVersions })`) coalesces version checks into 1 network call AND ensures `'loan_types'` is cached even on cold visit to `/admin/pengajuan-pinjaman`.

---

## Question 5: Existing Unit Test Coverage

### Core Cache & Service Tests
- `src/utils/masterSyncCache.test.ts` (`describe('masterSyncCache', ...)` at line 142) — covers `loadSyncedMasterData`, `getServerSyncVersions`, `getCachedMasterIfFresh`, `invalidateMasterCache`, `clearAllMasterSyncCache`, IndexedDB & memory fallback.
- `src/services/memberSyncCache.test.ts` (`describe('memberSyncCache - anggota sync cache & service invalidations', ...)` at line 84) — covers `getAnggota`/`fetchAnggota`/`fetchAllAnggotaPaged` sync cache hit/miss/forceRefresh and invalidation across member mutations.
- `src/services/productSyncCache.test.ts` (`describe('productSyncCache - deposit_types, loan_types & satker batch sync cache', ...)` at line 67) — covers `deposit_types`, `loan_types` (including `getActiveLoanTypes` active-only isolation at line 345), and `batchUpdateMemberSatker` invalidation.
- `src/services/memberService.test.ts` (`fetchAllAnggotaPaged & getAnggota` at line 847; `extractMemberTHP and getActiveMembersForLoan` at line 711).
- `src/services/koperasiService.test.ts` (`fetchAllAnggotaPaged & getAnggota` at line 39; `Loan Types & Loans Domain` at line 340).
- `src/utils/memberSearchHelper.test.ts` — covers `filterAndRankMembers`.

### Counter Page & Component Tests
- **POS (`/admin/kasir`)**:
  - `src/components/pos/PosMemberSearch.test.tsx` (`filterPosMembers`, keyboard nav, static markup)
  - `src/components/pos/SummaryPanel.test.tsx` (`SummaryPanel - Member Discount Visibility`)
  - *Gap*: No `src/pages/pos/index.test.tsx` exists.
- **Setoran (`/admin/setoran`)**:
  - `src/services/setoranService.test.ts` & `src/components/setoran/SetoranReceiptModal.test.tsx`
  - *Gap*: No `src/pages/admin/SetoranPage.test.tsx` or `TerimaSetoran.test.tsx` exists.
- **Penarikan Simpanan (`/admin/penarikan-simpanan`)**:
  - `src/pages/admin/penarikan-simpanan/index.test.tsx` (static markup tab & search input render check)
  - Plus tab tests (`BulkLebaranTab.test.tsx`, `LebaranDatesTab.test.tsx`, `BulkDisbursementConfirmModal.test.tsx`, `CycleRecipientsModal.test.tsx`).
- **Pengajuan Pinjaman (`/admin/pengajuan-pinjaman`)**:
  - `src/pages/admin/PengajuanPinjaman.test.tsx` (1581 lines; covers rendering, `isActiveApplicantMember`, `SimulationPanel`, submission, etc.)
  - `src/components/common/MemberSelectAutosuggest.test.tsx` (covers `MemberSelectAutosuggest` & `filterAndSortMemberSuggestions`).
