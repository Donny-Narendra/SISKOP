---
phase: 117
plan: 9
completed_at: 2026-12-13T23:55:00Z
duration_minutes: 10
---

# Summary: Plan 117.9 — Cutover UI `/admin/loan-matrix` & `LoanScheduleModal` ke Engine 1 + Cancel Pembayaran

## Results
- 2 tasks completed (`src/pages/admin/LoanMatrix.tsx`, `src/components/loans/LoanScheduleModal.tsx`)
- All verifications passed (`npx tsc --noEmit`, `npx vitest run`, 0 native `alert/confirm/prompt`, 0 `"Gagal Debet"`)

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Perbarui `src/pages/admin/LoanMatrix.tsx` (Sync Cache Engine 1, Cancel Pembayaran Batch Modal, & Zero `alert()`) | `d511192f` | ✅ |
| 2 | Perbarui `src/components/loans/LoanScheduleModal.tsx` ke Engine 1 Virtual Schedule & Cancel Pembayaran | `ac023458` | ✅ |

## Deviations Applied
None — executed as planned.

## Files Changed
- `src/pages/admin/LoanMatrix.tsx`:
  - Removed the native `alert('Terjadi kesalahan saat memproses centang massal pinjaman.')` fallback and replaced it with dismissible inline React banners (`loan-matrix-inline-error`, `loan-matrix-inline-success`) alongside `feedback?.showToast`.
  - Added Engine 1 parallel loan indicators (`loan-type-code-badge-*`, `loan-type-filter-select`) and row-level summary metrics (`row-remaining-principal-*` and `row-next-unpaid-*` FIFO period).
  - Added multi-row selection checkboxes (`select-loan-cancel-*`), per-row action trigger (`cancel-pembayaran-row-btn-*`), toolbar button (`open-cancel-pembayaran-modal-btn`), manual server refresh button (`refresh-loan-matrix-btn` invalidating `'active_loans'`), and dedicated React confirmation modal **`Cancel Pembayaran Angsuran`** (`cancel-pembayaran-modal`) calling `batchCancelLoanPayments` (`action: 'cancel_pembayaran'`) with LIFO/target-period selector, Audit Mode toggle, and inline `409 Conflict` error display (`cancel-pembayaran-error`).
- `src/components/loans/LoanScheduleModal.tsx`:
  - Added Engine 1 virtual schedule reconstruction (`buildEngine1PeriodsForModal` via `hydrateLoanEngineStateFromRow` + `generateVirtualLoanSchedule` + `formatVirtualLoanScheduleId`) when Engine 1 metadata is present and schedule rows are incomplete, plus lightweight year filtering & 24-term pagination (`virtual-schedule-pagination`) for long tenors (> 24 months, e.g. 200 months).
  - Updated Sub-Modal 2 (`loan-uncheck-modal`) to **`Konfirmasi Cancel Pembayaran`** / **`Proses Cancel Pembayaran`** calling `toggleLoanSchedulePaid(..., false, ...)` with `loanId`, `termNumber`, `period`, `auditMode`, and `recordCashFlow` (dispatching `action: 'cancel_pembayaran'` and invalidating `'active_loans'`), plus inline `409 Conflict` error handling (`uncheck-error-banner`).
  - Preserved all required copy and `data-testid`s (`"Klik centang untuk batal bayar"`, `"Checkbox hanya digunakan untuk membatalkan status lunas yang sudah tercatat."`, `"Centang Semua s/d Bulan Tertentu"`), added Audit Mode & error banner (`evidence-error-banner`) to Evidence sub-modal, and kept 0 native dialogs and 0 `"Gagal Debet"`.

## Verification
- `npx tsc --noEmit`: ✅ Passed (exit code 0)
- `npx vitest run src/components/loans/LoanScheduleModal.test.tsx src/pages/admin/LoanMatrix.test.tsx`: ✅ Passed (2/2 files, 88/88 tests: 28 + 60)
- `npx vitest run src/services/loanMatrixService.test.ts src/services/loanService.test.ts src/components/loans/LoanDetailModal.test.tsx`: ✅ Passed (3/3 files, 127/127 tests)
- Text check `(Select-String -Path 'src\pages\admin\LoanMatrix.tsx','src\components\loans\LoanScheduleModal.tsx' -Pattern '\b(alert|confirm|prompt)\s*\(|Gagal Debet' | Measure-Object).Count`: ✅ Passed (`0` matches)

## Deferred
- Adding dedicated unit tests in `LoanMatrix.test.tsx` and `LoanScheduleModal.test.tsx` for the new `Cancel Pembayaran Angsuran` modal, 200-term virtual schedule pagination, and `409 Conflict` banner behavior (out of `117-9-PLAN.md` file scope; candidate for Plan 117.11 test wave).
