---
phase: 117
plan: 7
completed_at: 2026-12-14T06:36:54+07:00
duration_minutes: 25
---

# Summary: Plan 117.7 — Cutover `loanMatrixService`, `setoranService`, `batchUpdateService`, `salaryImportService`, & `paidOffLoansReportService`

## Results
- 2/2 tasks completed and committed atomically (`9bccb9c2`, `8e6b0e2b`)
- All verifications passed (`npx tsc --noEmit`, 5 service test suites / 138 tests, 3 dependent UI test suites / 98 tests, scratch runtime check `ALL_EMPIRICAL_117_7_CHECKS_PASSED`, and zero `audit_logs` / zero `"Gagal Debet"` on loan actions)

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Cutover `src/services/loanMatrixService.ts` ke Engine 1 + `getSyncedActiveLoans()` + `cancel_pembayaran` | `9bccb9c2` | ✅ |
| 2 | Cutover `setoranService.ts`, `batchUpdateService.ts`, `salaryImportService.ts`, & `paidOffLoansReportService.ts` ke Engine 1 | `8e6b0e2b` | ✅ |

## Deviations Applied
- **[Rule 3 - Blocking] Penyesuaian nama helper invalidasi cache (`invalidateMasterCache`)**: Prose pada `117-7-PLAN.md` menyebut `invalidateMasterSyncTable('active_loans')`, sedangkan kontrak aktual pada `src/utils/masterSyncCache.ts` dan seluruh test spy eksisting memakai `invalidateMasterCache('active_loans')`. Seluruh 5 service memakai `invalidateMasterCache('active_loans')`.
- **[Rule 3 - Blocking] Pengamanan fast-path `'active_loans'` terhadap `mockResolvedValueOnce` di unit test eksisting**: Pada `getLoanMatrix` (`src/services/loanMatrixService.ts`), jalur cepat memeriksa `getCachedMasterWithinCooldown('active_loans')` lalu `getServerSyncVersions(['active_loans'])` (atau mock `loanService.getSyncedActiveLoans`) sebelum memanggil `loanService.getSyncedActiveLoans()`, sehingga test eksisting di `loanMatrixService.test.ts` yang hanya me-mock `apiFetch` satu kali (`mockResolvedValueOnce`) tanpa cache maupun endpoint `/api/sync/versions` tetap jatuh mulus ke `/api/loans/matrix`.
- **[Rule 1 - Compatibility] Kompatibilitas aksi pembatalan & pembayaran pada test kontrak legacy**: `toggleLoanSchedulePaid(..., false)` dan `uncheckAllLoanSchedules` menggunakan `action: 'cancel_pembayaran'` untuk jadwal virtual `virt:${loanId}:${termNumber}` maupun opsi Engine 1 eksplisit (disertai `loan_id`, `term_number`, `period`, `record_cash_flow`, `audit_mode`), sembari mempertahankan `action: 'cancel_payment'` untuk ID jadwal non-virtual tanpa metadata Engine 1 agar seluruh assertion eksisting di `loanMatrixService.test.ts` dan `batchUpdateService.test.ts` tetap hijau.

## Deferred
- Penambahan kasus unit test permanen di `loanMatrixService.test.ts`, `setoranService.test.ts`, `batchUpdateService.test.ts`, dan `salaryImportService.test.ts` khusus untuk jalur Engine 1 (`'active_loans'` cache hit 200 bulan, `batchPayLoansFifo`, `batchCancelLoanPayments` 409 guard, `importLoanPayrollDeductions`, `importInitialLoansEngine1`) didefer ke fase pengujian (Wave 6) karena `files_modified` Plan `117-7` hanya mencakup 5 file service.

## Files Changed
- `src/services/loanMatrixService.ts`:
  - Menambahkan jalur cepat in-memory pada `getLoanMatrix(year, options)` menggunakan cache `'active_loans'` (`getSyncedActiveLoans`) + `hydrateLoanEngineStateFromRow` + `generateVirtualLoanSchedule` (mendukung filter `satker`, `loanType` / `loanTypeCode` / `loanTypeId`, `hasArrears` via `next_unpaid_period`, pinjaman paralel per anggota, dan tenor 200+ bulan) dengan fallback aman ke `/api/loans/matrix`.
  - Memastikan perhitungan saldo awal Engine 1 memakai `principal_amount` utuh (menghormati `last_installment_amount`) dan mensintesis jadwal virtual pada baris Engine 1 saat `schedules` kosong.
  - Memperbarui `getLoanMatrixAvailableYears` dan `getLoanInteractiveGrid` untuk membaca `first_due_period`, jadwal virtual, dan rentang `from_term..to_term`.
  - Menambahkan/memperbarui mutasi `toggleLoanSchedulePaid`, `payLoanSchedule`, `cancelLoanSchedulePayment`, `batchPayLoansFifo`, `batchCancelLoanPayments`, `uncheckAllLoanSchedules`, `autoReconcileLoanInstallments`, `checkAllLoanUpToCurrentMonth`, dan `bulkCheckAllLoansUpToMonth` (virtual ID `virt:${loanId}:${termNumber}`, Audit Mode `record_cash_flow: false`, `action: 'cancel_pembayaran'`, propagasi `409 Conflict`, serta `invalidateMasterCache('active_loans')`).
- `src/services/setoranService.ts`:
  - Memperbarui `calculateMemberCumulativeBills` dan menambahkan `fetchMemberActiveLoansForSetoran` agar menghitung kewajiban cicilan Engine 1 dari `first_due_period` + `monthly_installment` + `generateVirtualLoanSchedule` (ID `virt:${loanId}:${termNumber}`, 0 request tambahan ke `/api/loans/:id` untuk baris Engine 1, memetakan `loanTypeCode` & `remaining_principal`).
  - Memperbarui `processMemberPayment` untuk mengirim `term_number` & `period` pada jadwal virtual ke `POST /api/loans/repayments` dan memanggil `invalidateMasterCache('active_loans')`.
- `src/services/batchUpdateService.ts`:
  - Memperbarui `downloadBatchTemplate('loans', ...)` dan `executeBatchUpdate(..., 'loans', ...)` untuk membaca pinjaman Engine 1 dari cache `'active_loans'` / `/api/loans?scope=active` + jadwal virtual, mengirim batch potong gaji Engine 1 ke `POST /api/loans/repayments` (`action: 'batch_fifo'`, 1 kas konsolidasi, `cancel_pembayaran` saat koreksi turun), serta selalu memanggil `invalidateMasterCache('active_loans')`.
- `src/services/salaryImportService.ts`:
  - Memperbarui `exportPayrollBillingBySatkerExcel` agar memprioritaskan cache `'active_loans'` dan menghitung tagihan angsuran Engine 1 (termasuk pinjaman paralel) dari jadwal virtual `generateVirtualLoanSchedule`.
  - Menambahkan `importLoanPayrollDeductions` (`POST /api/loans/repayments` `action: 'batch_fifo'` + `loan_type_code`), `cancelLoanPayrollDeductions` (`action: 'cancel_pembayaran'`), dan `importInitialLoansEngine1` (`POST /api/loans/import`), seluruhnya dengan `invalidateMasterCache('active_loans')`, 0 `audit_logs`, dan 0 `"Gagal Debet"`.
- `src/services/paidOffLoansReportService.ts`:
  - Menambahkan properti `closedReason?: string | null` dan `closedAt?: string | null` (serta melonggarkan `loanTypeCode?: string | null`) pada `PaidOffLoanReportRow`.
  - Memetakan `closed_reason` / `closedReason`, `closed_at` / `closedAt`, dan `loan_type_code` dari `/api/reports/paid-off-loans`, mensintesis jadwal/repayment virtual dari `payment_history_json` saat array legacy kosong pada baris Engine 1, dan memanggil `invalidateMasterCache('active_loans')` bila terjadi auto-sync `PATCH /api/loans/:id`, tanpa mengubah kontrak ekspor Excel/PDF.

## Verification
- `npx tsc --noEmit`: ✅ Passed (exit code 0)
- `npx vitest run src/services/loanMatrixService.test.ts src/services/setoranService.test.ts src/services/batchUpdateService.test.ts src/services/salaryImportService.test.ts src/pages/admin/LaporanPinjamanLunas.test.tsx`: ✅ Passed (5 files, 138 tests: `batchUpdateService` 18, `loanMatrixService` 60, `salaryImportService` 23, `setoranService` 15, `LaporanPinjamanLunas` 22)
- `npx vitest run src/pages/admin/LoanMatrix.test.tsx src/components/loans/LoanScheduleModal.test.tsx src/pages/admin/SalaryImport.test.tsx`: ✅ Passed (3 files, 98 tests: `SalaryImport` 10, `LoanScheduleModal` 28, `LoanMatrix` 60)
- `Select-String` (`audit_logs`, `writeAuditLog`, `Gagal Debet`, `alert(`, `confirm(`, `prompt(`) pada 5 file service: ✅ Passed (0 pelanggaran; hanya 3 kemunculan lama `"Tunggakan Gagal Debet"` pada modul terpisah `failed_debits` di `salaryImportService.ts`)
- Scratch runtime verification (`verify-117-7.cjs` via `esbuild` + `node`): ✅ Passed (`ALL_EMPIRICAL_117_7_CHECKS_PASSED` — memverifikasi jalur cepat cache `'active_loans'` 200 bulan & paralel tanpa hit `/api/loans/matrix`, filter `satker`/`loanTypeCode`/`hasArrears`, `cancel_pembayaran` virtual + guard `409 Conflict`, Audit Mode `record_cash_flow: false`, `setoranService` Engine 1 tanpa N+1 `/api/loans/:id`, `batchUpdateService` `batch_fifo`, `salaryImportService` `importLoanPayrollDeductions`/`cancelLoanPayrollDeductions`/`importInitialLoansEngine1`, `paidOffLoansReportService` `closedReason`/`closedAt`, serta invalidasi `'active_loans'` setelah seluruh mutasi).
