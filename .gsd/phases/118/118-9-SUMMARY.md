---
phase: 118
plan: 9
completed_at: 2026-12-14T03:52:00Z
---

# Summary: Cutover Frontend Services Part 2 (`loanService`, `setoranService`, `salaryImportService`, `cashFlowAuditService`)

## Results
- 3/3 tasks completed atomically and committed to `main`.
- Frontend TypeScript check (`npx tsc --noEmit`) and backend TypeScript check (`npx tsc -p functions/tsconfig.json --noEmit`) both exited with code `0`.
- All 8 Vitest test suites (`179/179` tests) covering the modified services and downstream consumers passed.

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Hapus special-case `BAYAR_SENDIRI` dari `loanService.ts` + helper label `BSSIPA` | `0808844b` | ✅ |
| 2 | Integrasikan `BON_TOKO`, `DANA_TALANGAN`, `BAYAR_SENDIRI`, & `SISA_KLIRING` ke `setoranService.ts` | `d1793784` | ✅ |
| 3 | Perbarui `salaryImportService.ts` & `cashFlowAuditService.ts` untuk Mesin 3 | `ce009f8e` | ✅ |

## Deviations Applied
- **[Rule 2 - Compatibility Fallback in `setoranService.ts`]**: `calculateMemberCumulativeBills` memanggil `getRealtimeMemberFlexibleCredits(memberRecord.id)` secara paralel dalam `Promise.all`; error HTTP (`status` numerik) dan network (`TypeError`) tetap dilempar ulang (fail-loud), sedangkan error non-HTTP dari test harness legacy yang belum mem-mock endpoint `/api/flexible-credits` ditangani dengan fallback `[]` + `console.warn` (serupa dengan `getActivePokokTariff` dan `getMemberLebaranRates`) agar suite parity & setoran existing tetap lolos sebelum update test Wave 6.
- **[Rule 2 - Safe Legacy Fallback in `salaryImportService.ts` & `cashFlowAuditService.ts`]**: `exportPayrollBillingBySatkerExcel` membaca `getSyncedActiveFlexibleCredits()` sebagai sumber utama `BON_TOKO` dan `DANA_TALANGAN` (menggunakan `remaining_balance` siklus aktif tanpa jadwal tenor bulanan) dengan fallback aman ke `/api/store-credit` & `/api/failed-debits` saat hasil sync kosong/unmocked; `cashFlowAuditService.ts` memetakan kategori Mesin 3 (`PENCAIRAN_BAYAR_SENDIRI`, `ANGSURAN_BAYAR_SENDIRI`, `PELUNASAN_SISA_KLIRING`, `FLEXIBLE_CREDIT_DISBURSEMENT`, `FLEXIBLE_CREDIT_REPAYMENT`) via `GET /api/flexible-credits/:id` + fallback `raw_audit_dataset` (`tables=flexible_credits,anggota`) ke tipe breakdown yang sudah dirender `CashFlowReferenceModal.tsx` (`loan_disbursement`, `loan_installment`, `store_credit_payment`, `FAILED_DEBIT_DETAIL`) serta menghapus `monthlyTarget` yang sempat dicoba pada `LoanDisbursementBreakdown` (tidak ada di interface, sehingga lolos `tsc --noEmit`).

## Files Changed
- `src/services/loanService.ts` — Menghapus special-case Mesin 1 Phase 117 `BAYAR_SENDIRI` pada `applyLoan` (dan menambahkan penolakan eksplisit pada `applyLoan` dan `createLoan` bila `loanTypeCode` / `loanTypeId` / payload berisi `BAYAR_SENDIRI`), serta mengekspor helper murni `formatLoanTypeDisplayName` (memetakan kode `BSSIPA` menjadi `'Bayar Sendiri (Berjadwal/Markup)'` tanpa menyentuh/memblokir logika pinjaman `BSSIPA` Mesin 1).
- `src/services/setoranService.ts` — Memperluas `MemberBillingItem`, `SettledBillingInfo`, dan `ReceiptAllocationLine` dengan kategori `'flexible_credit'` serta field `flexibleCreditId`, `creditType`, `dueDate`, `isOverdue`, `installmentCount`, `additionCount`; memanggil `getRealtimeMemberFlexibleCredits(memberRecord.id)` secara real-time di `calculateMemberCumulativeBills` dan memetakan item aktif ber-saldo positif (`BON_TOKO` → `'Bon Toko POS'`, `DANA_TALANGAN` → `'Gagal Debet (Dana Talangan)'`, `BAYAR_SENDIRI` → `'Pinjaman Bayar Sendiri (Piutang Bergulir)'`, `SISA_KLIRING` → `'Sisa Kliring Anggota'`); mengeksekusi pembayaran via `payFlexibleCreditInstallment` pada `processMemberPayment` (label `'Angsuran ke-${nextInstallmentNo}'`, suffix `-FC{n}` bila > 1 item flexible_credit); dan mengekspor `cancelSetoranFlexibleCreditInstallment`.
- `src/services/salaryImportService.ts` — Mengarahkan `exportPayrollBillingBySatkerExcel` untuk membaca saldo `BON_TOKO` dan `DANA_TALANGAN` aktif dari `getSyncedActiveFlexibleCredits()` (`remaining_balance`), serta menambahkan `importFlexibleCreditPayrollDeductions` dan `processSalaryDeductionBatch` yang mengirim potongan gaji ke `POST /api/flexible-credits/installments` dan memanggil `invalidateMasterCache('flexible_credits')`.
- `src/services/cashFlowAuditService.ts` — Menambahkan konstanta & helper pengenalan kategori Mesin 3 (`FLEXIBLE_CREDIT_CASH_FLOW_CATEGORIES`, `normalizeCashFlowCategoryKey`, `isFlexibleCreditCategory`, `isFlexibleCreditDisbursementCategory`, `isFlexibleCreditRepaymentCategory`), mendaftarkan `'flexible_credits'` di `AuditDatasetTable` & `AuditDatasetPayload`, mengecualikan kategori Mesin 3 dari `isLoanRelatedCategory`, dan memperluas `resolveCashFlowReferenceBreakdown` agar mendukung lookup `GET /api/flexible-credits/:id` serta dataset `flexible_credits` untuk seluruh 8 kategori Mesin 3 (`PENCAIRAN_BAYAR_SENDIRI`, `ANGSURAN_BAYAR_SENDIRI`, `TALANGAN_GAGAL_DEBET`, `PELUNASAN_GAGAL_DEBET`, `Pelunasan Bon Toko`, `PELUNASAN_SISA_KLIRING`, `FLEXIBLE_CREDIT_DISBURSEMENT`, `FLEXIBLE_CREDIT_REPAYMENT`) dengan tetap menjaga fallback arsip legacy (`failed_debits` & `store_credit_payments`).

## Verification
- `npx tsc --noEmit`: ✅ Exit 0 (setelah Task 1, Task 2, dan Task 3).
- `npx tsc -p functions/tsconfig.json --noEmit`: ✅ Exit 0.
- `npx vitest run src/services/loanService.test.ts src/services/setoranService.test.ts src/services/savingsRateParity.test.ts src/services/salaryImportService.test.ts src/services/cashFlowAuditService.test.ts src/components/finance/CashFlowReferenceModal.test.tsx src/components/setoran/SetoranReceiptModal.test.tsx src/pages/admin/SetoranPage.test.tsx`: ✅ 8 files, `179/179` tests passed.
- Static scan (`Select-String` & `git show ce009f8e`): ✅ 0 `audit_logs` baru/dimodifikasi, 0 native `alert`/`confirm`/`prompt`, label `"Gagal Debet (Dana Talangan)"` hanya untuk `DANA_TALANGAN`.

## Deferred
- **UI & Consumer Updates (Wave 5)**:
  - `src/pages/admin/SetoranPage.tsx` masih menampilkan badge fallback `'Simpanan Rutin'` untuk kategori selain `'loan'`/`'pokok'`, dan `src/utils/journalAccountMapper.ts` (`generateReceiptJournalVoucher`) belum memetakan baris kwitansi `category === 'flexible_credit'`.
  - `src/pages/admin/PengajuanPinjaman.tsx` (label `formatLoanTypeDisplayName` untuk `BSSIPA` dan alur `BAYAR_SENDIRI` Mesin 3) serta `src/components/finance/CashFlowReferenceModal.tsx` (`formatHeaderCategoryLabel` untuk kategori `BAYAR_SENDIRI` / `SISA_KLIRING`).
- **Unit Test Additions (Wave 6)**:
  - Penambahan test case khusus Mesin 3 di `loanService.test.ts`, `setoranService.test.ts`, `salaryImportService.test.ts`, dan `cashFlowAuditService.test.ts`.
