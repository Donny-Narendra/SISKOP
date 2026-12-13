---
phase: 116
plan: 6
completed_at: 2026-12-14T01:37:00+07:00
duration_minutes: 4
---

# Summary: Plan 116.6 — Withdrawal Lock, Lebaran Cancel Pencairan, & POS Local Cache Patch Services

## Results
- 2/2 tasks completed and committed atomically
- TypeScript check (`npx tsc --noEmit`) and all targeted service + UI Vitest suites passed with exit code 0

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Enforce `BELANJA` (`KHUSUS_BELANJA_POS`) & `TIDAK_DITARIK` lock and `&realtime=1` reads in `withdrawal.service.ts` and `savingsWithdrawalService.ts` | `3b418d9e` | ✅ |
| 2 | Add Lebaran mass payout / cancel pencairan helpers in `bulkWithdrawalService.ts` and in-place `member_deposits` cache patch in `posCheckoutService.ts` | `95bae0b3` | ✅ |

## Deviations Applied
- `[Rule 2 - Missing Critical]` Updated `src/services/savingsWithdrawalService.test.ts` to assert `&realtime=1` on `getWithdrawableSavings`/`getLockedSavings` and expanded unit test coverage across `src/services/savingsWithdrawalService.test.ts`, `src/services/bulkWithdrawalService.test.ts`, and `src/services/posCheckoutService.test.ts` (`resolveEffectiveUsageMode`, `BELANJA` lock when `can_be_withdrawn: true`, `getLockedSavings`, `executeLebaranMassPayout`, `cancelLebaranPayoutCycle`, `cancelCompletedDisbursement`, `cancelCompletedLebaranPayout`, `cancelMemberLebaranPayout`, `member_deposits` cache invalidation, and non-throwing in-place `patchCachedMasterData` without version bump on POS checkout).
- `[Rule 2 - Missing Critical]` In `src/services/bulkWithdrawalService.ts`, exposed `executeLebaranMassPayout` (`action: 'execute'` via `/api/deposits/lebaran-payout`) alongside `cancelLebaranPayoutCycle`, `cancelCompletedDisbursement`, `cancelCompletedLebaranPayout`, and `cancelMemberLebaranPayout` (`action: 'cancel_pencairan'`) while normalizing backend `cancelledMembers`/`restoredAmount` and `cancelledCount`/`reversedAmount` response fields.

## Files Changed
- `src/services/withdrawal.service.ts` — Extended `DepositAccountApiItem`, `DepositTypeApiItem`, and `LockedDeposit` (`usage_mode`, `lock_reason`); added `resolveEffectiveUsageMode`; switched `getWithdrawableSavings` and `getLockedSavings` to `?realtime=1` reads; blocked `KHUSUS_BELANJA_POS` (`BELANJA`) and `TIDAK_DITARIK` from `getWithdrawableSavings` even with legacy `can_be_withdrawn = true`; surfaced `KHUSUS_BELANJA_POS` and `TIDAK_DITARIK` in `getLockedSavings` with Indonesian `lock_reason`; and added `await invalidateMasterCache('member_deposits')` to `withdrawSavings`.
- `src/services/savingsWithdrawalService.ts` — Re-exported `getLockedSavings`, `resolveEffectiveUsageMode`, and `type LockedDeposit` alongside existing withdrawal exports.
- `src/services/bulkWithdrawalService.ts` — Invalidated `'member_deposits'` cache in `approveAndExecuteDisbursement` and `executeReplayAllCycles`; added `executeLebaranMassPayout`, `cancelLebaranPayoutCycle`, `cancelCompletedDisbursement`, `cancelCompletedLebaranPayout`, and `cancelMemberLebaranPayout` calling `POST /api/deposits/lebaran-payout` and invalidating `'member_deposits'`, exported both individually and on `bulkWithdrawalService`.
- `src/services/posCheckoutService.ts` — Added non-throwing `patchMemberBelanjaCacheAfterCheckout` using `patchCachedMasterData('member_deposits', ...)` + `applyPosBelanjaSpend` after successful `POST /api/pos/checkout` when `paidDeposit > 0 && memberId`, updating `balance`, `total_out_all_time`, `monthly_summary`/`monthly_summary_json`, and `yearly_summary`/`yearly_summary_json` in place without version bump or network re-fetch (preserving `paid: true` when balance reaches Rp 0).
- `src/services/savingsWithdrawalService.test.ts`, `src/services/bulkWithdrawalService.test.ts`, `src/services/posCheckoutService.test.ts` — Added and verified unit tests covering all new and updated behaviors.

## Verification
- `npx tsc --noEmit`: ✅ Passed (exit 0)
- `npx vitest run src/services/savingsWithdrawalService.test.ts`: ✅ Passed (`1 test file passed, 7 tests passed`)
- `npx vitest run src/services/bulkWithdrawalService.test.ts src/services/posCheckoutService.test.ts`: ✅ Passed (`2 test files passed, 45 tests passed`)
- `npx vitest run src/services/savingsWithdrawalService.test.ts src/services/bulkWithdrawalService.test.ts src/services/posCheckoutService.test.ts`: ✅ Passed (`3 test files passed, 52 tests passed`)
- `npx vitest run src/pages/admin/penarikan-simpanan`: ✅ Passed (`5 test files passed, 10 tests passed`)

## Deferred
- UI integration of `usage_mode`/`lock_reason` display on `src/pages/admin/penarikan-simpanan/index.tsx` and the Cancel Pencairan button/modal on `src/pages/admin/penarikan-simpanan/LebaranDatesTab.tsx` belong to Wave 5 UI plans and were left out of scope for Plan `116-6`.
