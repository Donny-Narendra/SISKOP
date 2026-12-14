---
phase: 117
plan: 11
completed_at: 2026-12-13T23:59:00Z
---

# Summary: Plan 117.11 — Frontend Services & UI Engine 1 Regression Tests + Full Vitest Gate

## Results
- 2 tasks completed (`77ee69e8`, `a224df80`)
- All verifications passed: `npx tsc --noEmit` (exit 0), `npx tsc -p functions/tsconfig.json --noEmit` (exit 0), and full repository `npx vitest run` (**161/161 test files, 2,250/2,250 tests** passed, 0 skipped)

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Perbarui & perluas test suite services (`loanService`, `loanMatrixService`, `setoranService`) | `77ee69e8` | ✅ |
| 2 | Perbarui test suite UI pinjaman & jalankan FULL `npx vitest run` | `a224df80` | ✅ |

## Deviations Applied
- **[Rule 1 - Bug / Rule 3 - Blocking]** Updated `tests/dashboardMetrics.test.ts` so `createMockDb` supports `allResolver` and asserts `recalculateDashboardMetrics` against the Engine 1 `loans` 1-row JSON queries (`FROM loans l` / `IN ('completed', 'paid_off', 'paid')` with 0 `loan_schedules` queries) introduced in commit `13df8743`, unblocking the full `npx vitest run` gate (`14` active loans, `Rp 84.000.000` active balance, `10` paid / `4` unpaid current-period installments, `9` paid-off loans in current year).
- **[Rule 3 - Blocking]** Because the repository uses Vitest in Node environment without `@testing-library/react` or `jsdom`, interactive modal/error-handler assertions in `src/pages/admin/LoanMatrix.test.tsx` and `src/pages/admin/LaporanPinjamanLunas.test.tsx` use a scoped React hook harness (matching `src/contexts/AuthContext.test.tsx`) paired with `react-dom/server` `renderToStaticMarkup` and runtime `window.alert`/`window.confirm`/`window.prompt` spies.
- Restored 3 pre-existing generated `.pdf` files in repo root (`Lampiran-Kewajiban-Anggota-2026-06.pdf`, `Lampiran-Simpanan-Anggota-2026-06.pdf`, `Laporan-Keuangan-SIMKOP-2026-12-31.pdf`) modified by existing PDF exporter tests so they were not committed.

## Files Changed
- `src/services/loanService.test.ts` — Added Engine 1 tests for `getSyncedActiveLoans()` (`'active_loans'` cache hit/miss), `getRealtimeMemberLoans()` (`realtime=1` cache bypass), `buildVirtualSchedulesForLoanRow()` 200-month virtual schedule generation, `pruneArchivedLoanSummaries()`, `revertPendingLoan()`, `batchFifoLoanRepayments()`, `cancelLoanPayment()` (`cancel_pembayaran`, 0 `"Gagal Debet"`), and `'active_loans'` cache invalidation across mutations (60/60 tests pass).
- `src/services/loanMatrixService.test.ts` — Added Engine 1 fast-path tests (`getSyncedActiveLoans` + `generateVirtualLoanSchedule` for 200-month and parallel loans without `/api/loans/matrix`), server fallback test, `batchPayLoansFifo`, and `cancel_pembayaran` tests (`toggleLoanSchedulePaid` with virtual ID, `cancelLoanSchedulePayment`, `batchCancelLoanPayments`, `uncheckAllLoanSchedules`) + `'active_loans'` invalidation (64/64 tests pass).
- `src/services/setoranService.test.ts` — Added Engine 1 `calculateMemberCumulativeBills` + `processMemberPayment` tests computing arrears & current month dues from `first_due_period`, `monthly_installment`, `next_unpaid_period`, and `payment_history_json` with empty `loan_schedules` (`[]`), parallel multi-type loans, virtual `virt:` `schedule_id`/`term_number`/`period` submission, 0 N+1 `GET /api/loans/:id` calls, and `'active_loans'` cache invalidation (16/16 tests pass).
- `src/pages/admin/PengajuanPinjaman.test.tsx` — Added `getRealtimeMemberLoans` integration test without `loan_schedules`, simultaneous rendering of `same-type-active-loan-alert` (`REGULER` Top-Up + `min="2026-10-01"`) and `parallel-active-loans-panel` (`KHUSUS`), and 0 `"Gagal Debet"` assertion (68/68 tests pass).
- `src/pages/admin/ApprovalPinjaman.test.tsx` — Added `getRealtimeMemberLoans` hydration test into `approval-review-modal` (`approval-parallel-loans-panel` + `approval-topup-compensation-panel`), empty parallel list handling, and 0 `"Gagal Debet"` assertion (26/26 tests pass).
- `src/pages/admin/DetailPinjaman.test.tsx` — Strengthened assertions for 200-month virtual schedule (`200 Bulan`, `199 Bulan tersisa`, `2028-01-31`, `Pilih Termin Ke-24`, `Hal 1/9`), `yearly_summary_json` & `monthly_summary_json` values (`2026-02`, `200.000.000`, `199.000.000`), `Cancel Pembayaran`, `Lunas Kompensasi Top-Up` vs `Lunas Reguler`, and 0 `"Gagal Debet"` (6/6 tests pass).
- `src/components/loans/LoanDetailModal.test.tsx` — Strengthened assertions for 200-month virtual schedule (`Hal 1/9`, `2027-12-31`), `yearly_summary_json` & `monthly_summary_json` values (`2026-01`, `200.000.000`, `199.000.000`), `Lunas Kompensasi Top-Up` vs `Lunas Reguler` badges, `Cancel Pembayaran`, and 0 `"Gagal Debet"` (11/11 tests pass).
- `src/pages/admin/LoanMatrix.test.tsx` — Added interactive tests spying on `window.alert`, `window.confirm`, `window.prompt` when `FeedbackContext` (`showToast`) is unavailable on bulk check error (verifying 0 native dialog calls and inline React `role="alert"` banner `loan-matrix-inline-error`), plus **Cancel Pembayaran** modal flow (`open-cancel-pembayaran-modal-btn`, `cancel-pembayaran-modal`, Audit Mode checkbox, `409 Conflict` error display, and 0 `"Gagal Debet"`) (62/62 tests pass).
- `src/pages/admin/LaporanPinjamanLunas.test.tsx` — Added interactive `Ringkas Arsip Tahunan` modal test verifying `GET/POST /api/loans/prune-summaries`, `prune-modal-banner` feedback, `Lunas Kompensasi Top-Up` badge in detail modal, 0 `"Gagal Debet"`, and 0 `window.alert`/`window.confirm`/`window.prompt` calls (24/24 tests pass).
- `tests/dashboardMetrics.test.ts` — Updated `createMockDb` (`allResolver`) and `recalculateDashboardMetrics` test fixtures to match Engine 1 `loans` 1-row JSON queries (10/10 tests pass).

## Verification
- `npx vitest run src/services/loanService.test.ts src/services/loanMatrixService.test.ts src/services/setoranService.test.ts`: ✅ Passed (3 files, 140 tests)
- `npx vitest run src/pages/admin/PengajuanPinjaman.test.tsx src/pages/admin/ApprovalPinjaman.test.tsx src/pages/admin/DetailPinjaman.test.tsx src/components/loans/LoanDetailModal.test.tsx src/pages/admin/LoanMatrix.test.tsx src/pages/admin/LaporanPinjamanLunas.test.tsx src/components/loans/LoanScheduleModal.test.tsx`: ✅ Passed (7 files, 225 tests)
- `npx vitest run`: ✅ Passed (**161/161 test files, 2,250/2,250 tests**, 0 skipped)
- `npx tsc --noEmit`: ✅ Passed (exit code 0)
- `npx tsc -p functions/tsconfig.json --noEmit`: ✅ Passed (exit code 0)
- `Select-String` across loan UI pages, modals, and services (`\b(alert|confirm|prompt)\s*\(|Gagal Debet|gagal_debet`): ✅ 0 matches
