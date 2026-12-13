---
phase: 117
plan: 6
completed_at: 2026-12-14T06:28:00+07:00
duration_minutes: 15
---

# Summary: Plan 117.6 — Frontend Cache Registry `'active_loans'` & Cutover `loanService.ts` ke Engine 1

## Results
- 2/2 tasks completed and committed atomically (`b7c5a688`, `d65b157a`)
- All verifications passed (`npx tsc --noEmit`, `npx vitest run` on 12 related loan & sync suites / 321 tests, scratch runtime check `ALL_EMPIRICAL_CHECKS_PASSED`, and zero forbidden terms)

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Daftarkan `'active_loans'` ke `src/utils/masterSyncCache.ts` | `b7c5a688` | ✅ |
| 2 | Cutover `src/services/loanService.ts` dengan `getSyncedActiveLoans`, `getRealtimeMemberLoans`, & Virtual Schedule | `d65b157a` | ✅ |

## Deviations Applied
- **[Rule 3 - Blocking] Penyesuaian nama helper `masterSyncCache.ts`**: Prose pada `117-6-PLAN.md` menyebut `getSyncedMasterData` dan `invalidateMasterSyncTable`, sedangkan kontrak aktual repositori pada `src/utils/masterSyncCache.ts` dan seluruh test spy di `src/` memakai `loadSyncedMasterData` dan `invalidateMasterCache` (pola yang sama dengan Engine 2 `depositManagementService.ts`). Signature dan ekspor kanonik `loadSyncedMasterData` & `invalidateMasterCache` dipertahankan agar 100% kompatibel dengan test suite eksisting, sambil menambahkan `'active_loans'` ke `SyncMasterTable`, `ACTIVE_LOANS_SYNC_ENDPOINT`, `extractArrayPayload`, `extractActiveLoansPayload`, dan `MASTER_SYNC_TABLE_CONFIGS`.

## Deferred
- Penambahan kasus unit test permanen di `src/utils/masterSyncCache.test.ts` dan `src/services/loanService.test.ts` khusus untuk ekspor baru (`getSyncedActiveLoans`, `getRealtimeMemberLoans`, `cancelLoanPayment`, `revertPendingLoan`, `pruneArchivedLoanSummaries`) didefer ke fase pengujian (Wave 6) karena `files_modified` Plan `117-6` membatasi perubahan hanya pada `src/utils/masterSyncCache.ts` dan `src/services/loanService.ts`.

## Files Changed
- `src/utils/masterSyncCache.ts`: Menambahkan `'active_loans'` ke `SyncMasterTable`, `ACTIVE_LOANS_SYNC_ENDPOINT = '/api/loans?scope=active'`, `extractArrayPayload`, `extractActiveLoansPayload` (`{ loans }`, `{ data }`, maupun array langsung), serta peta konfigurasi `MASTER_SYNC_TABLE_CONFIGS`.
- `src/services/loanService.ts`:
  - Memperluas interface `Loan`, `LoanSchedule`, dan `LoanRepayment` dengan seluruh kolom & ringkasan Engine 1 (`loan_type_code`, `first_due_period`, `monthly_installment`, `last_installment_amount`, `paid_terms_count`, `paid_principal`, `remaining_principal`, `next_unpaid_period`, `closed_at`, `closed_reason`, `refinanced_loan_id`, `payment_history_json`, `monthly_summary_json`, `yearly_summary_json`, `payment_history`, `monthly_summary`, `yearly_summary`).
  - Menambahkan & mengekspor `normalizeEngine1LoanRow`, `buildVirtualSchedulesForLoanRow`, `getSyncedActiveLoans` (cache IndexedDB `'active_loans'` + `/api/loans?scope=active`), `getRealtimeMemberLoans` (bypass cache via `GET /api/loans?member_id=...&realtime=1`, `cache: 'no-store'`), `getLoanDetail`, `cancelLoanPayment` (`action: 'cancel_pembayaran'`), `batchFifoLoanRepayments`, `revertPendingLoan`, `getPrunableLoanSummaryYears`, `pruneArchivedLoanSummaries`, serta method `createLoan`, `submitLoan`, `updateLoan`, `payLoanInstallment`, dan `getLoans` pada `loanService`.
  - Memperbarui `computeRealRemainingPrincipal`, `computeEarliestUnpaidScheduleInfo`, `getActiveLoansWithSchedulesByMember`, `getLoanById`, `getLoanSchedules`, dan `getMemberTHP` untuk mendukung jadwal virtual Engine 1 dan kolom `remaining_principal` tanpa memecahkan kontrak uji eksisting.
  - Menginvalidasi cache `'active_loans'` (`invalidateMasterCache('active_loans')`) pada seluruh mutasi (`syncInitialLoanBalances`, `bulkSettleLoanInstallments`, `cancelLoanPayment`, `batchFifoLoanRepayments`, `revertPendingLoan`, `pruneArchivedLoanSummaries`, `deleteLoan`, `updateLoan`, `applyLoan`/`createLoanApplication`/`createLoan`/`submitLoan`, `approveLoan`/`approveLoanApplication`, `rejectLoan`, `paySchedule`, `makePayment`/`recordLoanRepayment`/`fullPayoff`, `payLoanInstallment`), serta mendukung `loan_type_code: 'BAYAR_SENDIRI'` pada payload pengajuan.

## Verification
- `npx tsc --noEmit`: ✅ Passed (exit code 0)
- `npx vitest run src/utils/masterSyncCache.test.ts src/services/loanService.test.ts`: ✅ Passed (2 files, 81 tests: 25 + 56)
- `npx vitest run` (12 related suites: `loanMatrixService`, `batchUpdateService`, `LoanScheduleModal`, `initialLoansParser`, `setoranService`, `savingsRateParity`, `LoanDetailModal`, `koperasiService`, `productSyncCache`, `ApprovalPinjaman`, `PengajuanPinjaman`, `LoanMatrix`): ✅ Passed (12 files, 321 tests)
- `Select-String` (`audit_logs`, `Gagal Debet`, `gagal_debet`, `cancel_payment`, `alert(`, `confirm(`, `prompt(`) pada `src/utils/masterSyncCache.ts` & `src/services/loanService.ts`: ✅ Passed (0 matches)
- Scratch runtime verification (`verify-117-6.cjs` via `esbuild` + `node`): ✅ Passed (`ALL_EMPIRICAL_CHECKS_PASSED` — memverifikasi `MASTER_SYNC_TABLE_CONFIGS.active_loans`, jadwal virtual 200 bulan `virt:loan-200:200`, cache hit `getSyncedActiveLoans`, bypass `cache: 'no-store'` pada `getRealtimeMemberLoans`, `action: 'cancel_pembayaran'`, serta invalidasi `'active_loans'` setelah `cancelLoanPayment`, `pruneArchivedLoanSummaries`, dan `revertPendingLoan`).
