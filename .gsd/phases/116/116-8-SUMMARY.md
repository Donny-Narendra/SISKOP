---
phase: 116
plan: 8
completed_at: 2026-12-14T01:51:00+07:00
duration_minutes: 10
---

# Summary: Plan 116.8 — Penarikan Simpanan (BELANJA Lock & Lebaran Cancel Pencairan) & POS UI Cutover

## Results
- 2/2 tasks completed and committed atomically
- Frontend & backend TypeScript checks (`npx tsc --noEmit`, `npx tsc -p functions/tsconfig.json --noEmit`), Vite production build (`npm run build`), and all targeted UI & service Vitest suites (`index.test.tsx`, `BulkLebaranTab.test.tsx`, `BulkDisbursementConfirmModal.test.tsx`, `LebaranDatesTab.test.tsx`, `CycleRecipientsModal.test.tsx`, `pos/index.test.tsx`, `SplitPaymentModal.test.tsx`, `bulkWithdrawalService.test.ts`) passed with exit code 0
- Zero occurrences of `window.confirm`, `window.alert`, `alert(...)`, or `audit_logs` across all 6 modified UI files

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Surface `BELANJA` POS-only lock in `penarikan-simpanan/index.tsx` and align `BulkLebaranTab.tsx` / `BulkDisbursementConfirmModal.tsx` 100% payout UI with Satker filter & checklist | `f2cc5084` | ✅ |
| 2 | Add cycle-level and per-member **Cancel Pencairan** controls to `LebaranDatesTab.tsx` & `CycleRecipientsModal.tsx` and verify POS realtime `BELANJA` flow in `src/pages/pos/index.tsx` | `0748cebf` | ✅ |

## Deviations Applied
- `[Rule 2 - Missing Critical]` Added `nomor_referensi` and `satker` fields to `LebaranSimulationMember` in `functions/api/deposits/lebaran-cycles.ts` & `src/services/bulkWithdrawalService.ts`, and added `member_ids` (`memberIds`) checklist filtering + scoped partial-cycle append support in `functions/api/deposits/lebaran-payout.ts` & `src/services/bulkWithdrawalService.ts` so the `BulkLebaranTab` Satker filter, multi-field search (`No. Ref`, `NRP`, `Nama`, `Satker`), and recipient checklist (defaulting all `balance > 0` checked) execute accurately end-to-end instead of remaining cosmetic.
- `[Rule 2 - Missing Critical]` Added `executePosCheckoutWithRefresh` in `src/pages/pos/index.tsx` to also refresh `getMemberFinancials(selectedMember.id)` on failed checkouts (e.g., HTTP `409` insufficient `BELANJA` balance) so the open `SplitPaymentModal` immediately displays realtime D1 balances without clearing the cart.
- `[Rule 1 - Bug]` Added targeted SSR and helper unit tests across `index.test.tsx`, `BulkLebaranTab.test.tsx`, `BulkDisbursementConfirmModal.test.tsx`, `LebaranDatesTab.test.tsx`, `CycleRecipientsModal.test.tsx`, and `pos/index.test.tsx` to empirically verify all newly added UI controls and checkout conflict handling.

## Files Changed
- `functions/api/deposits/lebaran-cycles.ts` — Included `a.nomor_referensi` and `satker` in `fetchEligibleLebaranEngineAccounts` and `computeLebaranSimulation` (`LebaranSimulationMember`).
- `functions/api/deposits/lebaran-payout.ts` — Added optional `member_ids` (`memberIds`) filtering and scoped partial-batch completion handling in `handleExecutePayout` with consolidated `cash_flow` description merging.
- `src/services/bulkWithdrawalService.ts` — Added optional `nomor_referensi`/`satker` on `LebaranSimulationMember`, optional `satker` parameter on `simulateLebaranDisbursement`, and optional `memberIds` payload forwarding in `executeLebaranMassPayout`.
- `src/pages/admin/penarikan-simpanan/index.tsx` — Added exported `LockedSavingsCard` distinguishing `KHUSUS_BELANJA_POS` (`"Khusus Belanja POS"` amber badge + `"Khusus Belanja di Kasir POS"` lock explanation) from `TIDAK_DITARIK` (`"Terkunci"`), and refreshed both `getWithdrawableSavings` and `getLockedSavings` after `handleSubmitWithdrawal`.
- `src/pages/admin/penarikan-simpanan/BulkLebaranTab.tsx` — Removed native `alert(...)` in `handleExportExcel` (using inline `executionError`), added Satker filter dropdown (`#lebaran-satker-filter`), upgraded search across `No. Ref`, `NRP`, `Nama`, `Satker`, and rekening, added per-member & select-all checklist defaulting all `balance > 0` checked, updated summary metrics & Excel export for 100% payout -> Rp 0, and switched execution to `bulkWithdrawalService.executeLebaranMassPayout`.
- `src/pages/admin/penarikan-simpanan/BulkDisbursementConfirmModal.tsx` — Updated modal copy to state 100% saldo terkumpul -> Rp 0 while preserving `paid: true` compliance history and updating `member_deposits` + consolidated `cash_flow`, plus optional `satkerLabel` summary badge.
- `src/pages/admin/penarikan-simpanan/LebaranDatesTab.tsx` — Added `"Cancel Pencairan"` button on `COMPLETED` cycles, exported React confirmation modal `CancelCycleConfirmModal` calling `bulkWithdrawalService.cancelLebaranPayoutCycle`, success banner showing restored member count & Rupiah amount, and `onUpdated` sync from `CycleRecipientsModal`.
- `src/pages/admin/penarikan-simpanan/CycleRecipientsModal.tsx` — Added `onUpdated?: () => void`, per-member `"Cancel Pencairan"` button column for `COMPLETED` cycles, exported inline React confirmation prompt `MemberCancelInlinePrompt` calling `bulkWithdrawalService.cancelLebaranPayoutCycle({ cycleId, memberId, reason })`, modal feedback banner, and dynamic live total/count updates.
- `src/pages/pos/index.tsx` — Extracted `executePosCheckoutWithRefresh` preserving realtime `getMemberFinancials` refresh after checkout, refreshing realtime financials on failure, and displaying server HTTP `409` insufficient `BELANJA` errors via `showToast(..., 'error')` without clearing the cart.
- `src/pages/admin/penarikan-simpanan/index.test.tsx`, `BulkLebaranTab.test.tsx`, `BulkDisbursementConfirmModal.test.tsx`, `LebaranDatesTab.test.tsx`, `CycleRecipientsModal.test.tsx`, `src/pages/pos/index.test.tsx` — Added regression assertions covering `KHUSUS_BELANJA_POS` vs `TIDAK_DITARIK` cards, Satker filter + `No. Ref`/`NRP`/`Nama`/`Satker` search + default checked `balance > 0` summary, 100% confirm modal copy, cycle & per-member `Cancel Pencairan` confirmation UI, and POS realtime `BELANJA` checkout refresh + 409 error handling.

## Verification
- `Select-String` audit across all 6 modified UI files for `window.confirm|window.alert|\balert\s*\(|audit_logs`: ✅ Passed (0 matches)
- `npx tsc --noEmit`: ✅ Passed (exit 0)
- `npx tsc -p functions/tsconfig.json --noEmit`: ✅ Passed (exit 0)
- `npx vitest run src/pages/admin/penarikan-simpanan/index.test.tsx src/pages/admin/penarikan-simpanan/BulkLebaranTab.test.tsx src/pages/admin/penarikan-simpanan/BulkDisbursementConfirmModal.test.tsx src/services/bulkWithdrawalService.test.ts`: ✅ Passed (`4 test files passed, 38 tests passed`)
- `npx vitest run src/pages/admin/penarikan-simpanan/index.test.tsx src/pages/admin/penarikan-simpanan/BulkLebaranTab.test.tsx src/pages/admin/penarikan-simpanan/BulkDisbursementConfirmModal.test.tsx src/pages/admin/penarikan-simpanan/LebaranDatesTab.test.tsx src/pages/admin/penarikan-simpanan/CycleRecipientsModal.test.tsx src/pages/pos/index.test.tsx src/components/pos/SplitPaymentModal.test.tsx`: ✅ Passed (`7 test files passed, 47 tests passed`)
- `npm run build`: ✅ Passed (exit 0, built in 1.29s)

## Deferred
- Backend & full-repo Vitest suites (`116-9-PLAN.md`, `116-10-PLAN.md`) and local D1 end-to-end verification + `STATE.md` milestone update (`116-11-PLAN.md`) belong to Waves 6–7.
