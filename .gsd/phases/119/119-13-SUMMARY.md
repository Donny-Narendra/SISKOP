---
phase: 119
plan: 13
completed_at: 2026-12-14T17:18:13+07:00
duration_minutes: 8
---

# Summary: Plan 119.13 — Active-Member Dropdown Filtering & `RESIGNED_DEBT` UI Badges Across Counters

## Results
- `3/3` tasks completed and committed atomically (`f114031a`, `4fec5c31`, `e1987a90`)
- `memberService.ts` includes `'RESIGNED_DEBT'` in `Anggota.membership_status`, `CreateMemberInput.membership_status`, and `INACTIVE_SYNCED_MEMBER_STATUSES` (excluding `RESIGNED_DEBT` from `isActiveSyncedMember()` and `getSyncedActiveMembers()`, which covers `PengajuanPinjaman.tsx`, `POSPage` / `PosMemberSearch`, and `GagalDebet.tsx`), and exports `getSyncedSetoranEligibleMembers()`
- `ManajemenAnggota.tsx` displays `'Keluar (Sisa Kliring)'` purple badge in both table rows and the edit modal status panel, and hides the Suspend/Activate toggle for `['RESIGNED', 'RESIGNED_DEBT', 'BLOCKED']`
- `SetoranPage.tsx` and `setoranService.ts` allow `RESIGNED_DEBT` exclusively for `SISA_KLIRING` repayments (skipping Simpanan & Scheduled Loans in `calculateMemberCumulativeBills`, rendering the `"Keluar — Sisa Kliring"` purple badge and `"Anggota berstatus Keluar — Sisa Kliring. Hanya pelunasan Sisa Kliring yang aktif."` notice, and invalidating `'anggota'` alongside `'flexible_credits'` on `SISA_KLIRING` payoff)
- `ComplianceMatrix.tsx`, `LoanMatrix.tsx`, and `GagalDebet.tsx` exclude `RESIGNED_DEBT` (alongside `SUSPENDED`, `RESIGNED`, `BLOCKED`) from bulk checks, arrears calculations, and new `Gagal Debet (Dana Talangan)` selection while rendering `'Keluar (Sisa Kliring)'` badges on historical rows
- Zero native browser dialogs (`alert`/`confirm`/`prompt`) across all touched UI files

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Update `memberService.ts` and `ManajemenAnggota.tsx` for `RESIGNED_DEBT` status & active-only filtering | `f114031a` | ✅ |
| 2 | Allow `SISA_KLIRING`-only repayment in `SetoranPage`/`setoranService` and enforce active guards in `ComplianceMatrix`, `LoanMatrix`, & `GagalDebet` | `4fec5c31` | ✅ |
| 3 | Add Vitest tests in `src/services/__tests__/memberActiveFilterPhase119.test.ts` | `e1987a90` | ✅ |

## Deviations Applied
- **[Rule 1 - Bug] Updated `src/pages/admin/SetoranPage.test.tsx` mock from `getSyncedActiveMembers` to `getSyncedSetoranEligibleMembers`**: After updating `fetchSyncedActiveSetoranMembers()` in `src/pages/admin/SetoranPage.tsx` to call `getSyncedSetoranEligibleMembers()` per Task 2, the pre-existing unit test in `src/pages/admin/SetoranPage.test.tsx` failed because it mocked and asserted `getSyncedActiveMembers`. Updated `SetoranPage.test.tsx` to mock `getSyncedSetoranEligibleMembers` and verify both `ACTIVE` and `RESIGNED_DEBT` eligibility without direct `/api/members` calls.

## Files Changed
- `src/services/memberService.ts` — Added `'RESIGNED_DEBT'` to `Anggota.membership_status`, `CreateMemberInput.membership_status`, and `INACTIVE_SYNCED_MEMBER_STATUSES`; exported `getSyncedSetoranEligibleMembers()`.
- `src/pages/admin/ManajemenAnggota.tsx` — Added `'Keluar (Sisa Kliring)'` label and purple pill styling in `getStatusText()`, table status column, and edit modal read-only status card; added `'RESIGNED_DEBT'` to the suspend/activate button exclusion list.
- `src/services/setoranService.ts` — Extracted `mapFlexibleCreditsToBillingItems()`, updated `calculateMemberCumulativeBills()` so `RESIGNED_DEBT` skips Simpanan/Loans and loads only `SISA_KLIRING` from `getRealtimeMemberFlexibleCredits()`, added optional `membership_status`/`status` to `MemberBillingSummary['member']`, and updated `processMemberPayment()` to invalidate both `'flexible_credits'` and `'anggota'` caches on `SISA_KLIRING` payoff.
- `src/pages/admin/SetoranPage.tsx` — Switched `fetchSyncedActiveSetoranMembers()` to `getSyncedSetoranEligibleMembers()`, added `"Keluar — Sisa Kliring"` purple badges in member dropdown and selected-member card, added `resigned-debt-setoran-notice` info banner, and refreshed eligible members after full `SISA_KLIRING` payoff.
- `src/pages/admin/SetoranPage.test.tsx` — Aligned `koperasiService` mock with `getSyncedSetoranEligibleMembers()` (`[Rule 1 - Bug]`).
- `src/pages/admin/ComplianceMatrix.tsx` — Added `INACTIVE_COMPLIANCE_MEMBER_STATUSES` (`SUSPENDED`, `RESIGNED`, `RESIGNED_DEBT`, `BLOCKED`) across `buildBulkCheckPlan`, `membersInArrears`, and `renderCell`, and added `'Keluar (Sisa Kliring)'` badge on historical rows.
- `src/pages/admin/LoanMatrix.tsx` — Added `INACTIVE_LOAN_MEMBER_STATUSES` (`SUSPENDED`, `RESIGNED`, `RESIGNED_DEBT`, `BLOCKED`) to `isEligibleBulkRow()` and rendered `'Keluar (Sisa Kliring)'` badge on historical rows.
- `src/pages/admin/GagalDebet.tsx` — Switched Modal 1 member selector fetch in `loadData()` from `getAnggota()` to `getSyncedActiveMembers({ forceRefresh })` while keeping `allRecords` intact and preserving `"Gagal Debet (Dana Talangan)"` terminology.
- `src/services/__tests__/memberActiveFilterPhase119.test.ts` — Added 4 Vitest specs covering `isActiveSyncedMember`, `getSyncedActiveMembers` vs `getSyncedSetoranEligibleMembers`, `RESIGNED_DEBT` `SISA_KLIRING`-only `calculateMemberCumulativeBills`, and dual cache invalidation on `SISA_KLIRING` payoff.

## Verification
- `npx tsc --noEmit`: ✅ Passed (exit code `0`)
- `npx vitest run src/services/__tests__/memberActiveFilterPhase119.test.ts`: ✅ Passed (`1` file, `4/4` tests passed)
- `npx vitest run src/services/__tests__/memberActiveFilterPhase119.test.ts src/pages/admin/SetoranPage.test.tsx src/services/setoranService.test.ts src/services/memberService.test.ts src/pages/admin/ManajemenAnggota.test.tsx src/pages/admin/ComplianceMatrix.test.tsx src/pages/admin/LoanMatrix.test.tsx src/pages/admin/PengajuanPinjaman.test.tsx src/pages/pos/index.test.tsx`: ✅ Passed (`9` files, `298/298` tests passed)
- Static native dialog audit (`Select-String` on touched UI & service files for `\b(alert|confirm|prompt)\s*\(`): ✅ Passed (`0` matches)

## Deferred
- Out-of-scope note from `RESEARCH.md`: `src/pages/admin/BukuBesarBonToko.tsx` was outside Plan 119.13's `files_modified` scope and was not modified here.
