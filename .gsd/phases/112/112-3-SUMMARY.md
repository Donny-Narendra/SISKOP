---
phase: 112
plan: 3
completed_at: 2026-12-12T10:42:23+07:00
---

# Summary: Plan 112.3 — Connect Terima Setoran & Penarikan Simpanan to Synced Active Members + Manual Refresh

## Results
- 3/3 tasks completed and committed atomically
- All typechecks (`npx tsc --noEmit`) and Vitest suites (8 test files, 31 tests) passed

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Wire `getSyncedActiveMembers` and manual `RefreshCw` button into `SetoranPage.tsx` | `fcd63cd1` | ✅ |
| 2 | Wire `getSyncedActiveMembers` and manual `RefreshCw` button into `penarikan-simpanan/index.tsx` | `7355552e` | ✅ |
| 3 | Add and extend Vitest tests for `SetoranPage` and `PenarikanSimpanan` | `67bf7279` | ✅ |

## Deviations Applied
- `[Rule 3 - Blocking]` In `src/pages/admin/penarikan-simpanan/index.tsx`, normalized `bankAccount: selectedAnggota.bank_account_number ?? undefined` when switching from the removed local `Anggota` interface (`bank_account_number?: string`) to the shared `memberService.ts` `Anggota` type (`bank_account_number?: string | null`), keeping compatibility with `RecordManualLebaranPayload.bankAccount?: string`.

## Files Changed
- `src/pages/admin/SetoranPage.tsx` — Switched member loading to `getSyncedActiveMembers` via exported `fetchSyncedActiveSetoranMembers`, added `isRefreshingMembers` + `loadActiveMembers` (preserving `selectedMember` and unsaved `payAmounts`), removed redundant inline status filter, and added the `"Segarkan daftar anggota"` `RefreshCw` button in the `"Cari & Pilih Anggota"` header alongside the existing `"Muat ulang tagihan"` button.
- `src/pages/admin/penarikan-simpanan/index.tsx` — Switched member loading to `getSyncedActiveMembers` and shared `Anggota` type via exported `fetchSyncedActiveWithdrawalMembers`, removed duplicate local `Anggota` interface, added `isRefreshingMembers` + `loadActiveMembers`, and placed the `"Segarkan daftar anggota"` `RefreshCw` button next to the member search bar without using `useFeedback()`.
- `src/pages/admin/SetoranPage.test.tsx` — Added static render assertions (`Cari & Pilih Anggota`, `Segarkan daftar anggota`, `Muat ulang tagihan`) and `fetchSyncedActiveSetoranMembers` delegation tests for initial load and `forceRefresh: true`.
- `src/pages/admin/penarikan-simpanan/index.test.tsx` — Extended existing 3-tab and placeholder test to assert `title="Segarkan daftar anggota"` / `aria-label="Segarkan daftar anggota"` rendering, plus `fetchSyncedActiveWithdrawalMembers` delegation tests for initial load and `forceRefresh: true`.

## Verification
- `npx tsc --noEmit`: ✅ Exit code 0 (ran after all edits including tests)
- `npx vitest run src/pages/admin/SetoranPage.test.tsx src/pages/admin/penarikan-simpanan/index.test.tsx src/services/setoranService.test.ts`: ✅ 3 test files passed (18 tests passed)
- `npx vitest run src/pages/admin/penarikan-simpanan/ src/pages/admin/SetoranPage.test.tsx src/services/setoranService.test.ts src/components/setoran/SetoranReceiptModal.test.tsx`: ✅ 8 test files passed (31 tests passed)

## Must-Haves Confirmed
- `SetoranPage.tsx` loads active members via `getSyncedActiveMembers()`, renders `RefreshCw` (`title="Segarkan daftar anggota"`) in the member selector header calling `getSyncedActiveMembers({ forceRefresh: true })`, preserves `filterAndRankMembers` & badges, and keeps live D1 `calculateMemberCumulativeBills` / deposit queries untouched.
- `penarikan-simpanan/index.tsx` loads active members via `getSyncedActiveMembers()`, renders `RefreshCw` (`title="Segarkan daftar anggota"`) next to the search bar calling `getSyncedActiveMembers({ forceRefresh: true })`, preserves `filterAndRankMembers` & badges, and keeps live D1 `getWithdrawableSavings` / `getLockedSavings` queries untouched.
- Both pages pass static render and service delegation tests with zero regressions across Setoran and Penarikan Simpanan test suites.
