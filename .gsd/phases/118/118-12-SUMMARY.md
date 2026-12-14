---
phase: 118
plan: 12
completed_at: 2026-12-14T11:20:00Z
---

# Summary: Cutover UI `/admin/setoran`, `PengajuanPinjaman` (`BAYAR_SENDIRI` Mesin 3 & Label `BSSIPA`), & `CashFlowReferenceModal`

## Results
- 3/3 tasks completed atomically and committed to `main`.
- Frontend TypeScript check (`npx tsc --noEmit`) exited with code `0` after every task and after final edits.
- Static scans across all 3 modified files confirmed `0` native dialogs (`alert`/`confirm`/`prompt`), `0` `audit_logs` references, and `"Gagal Debet"` restricted strictly to `DANA_TALANGAN` / `FAILED_DEBIT_DETAIL`.
- Existing Vitest suites passed:
  - `src/pages/admin/SetoranPage.test.tsx`: 1 file, 2/2 tests passed.
  - `src/components/finance/CashFlowReferenceModal.test.tsx`: 1 file, 21/21 tests passed.
  - `src/pages/admin/laporan-keuangan/index.test.tsx`: 1 file, 98/98 tests passed.
  - `src/pages/admin/PengajuanPinjaman.test.tsx`: 67/68 tests passed; 1 test (`:1782-1784`) still asserts the superseded Phase 117 Mesin 1 `BAYAR_SENDIRI` label (deferred to `118-15-PLAN.md`).

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Tampilkan & proses item Mesin 3 (`BON_TOKO`, `DANA_TALANGAN`, `BAYAR_SENDIRI`, `SISA_KLIRING`) di `SetoranPage.tsx` | `05e8b73b` | ✅ |
| 2 | Cutover `BAYAR_SENDIRI` ke Mesin 3 & bedakan label `BSSIPA` di `PengajuanPinjaman.tsx` | `a5b0ee97` | ✅ |
| 3 | Daftarkan kategori & buku pembantu Mesin 3 pada `CashFlowReferenceModal.tsx` | `def497f3` | ✅ |

## Deviations Applied
None — executed as planned.

## Files Changed
- `src/pages/admin/SetoranPage.tsx` — Menambahkan rendering khusus item `item.category === 'flexible_credit'` dengan badge jenis piutang (`BON_TOKO`, `DANA_TALANGAN` -> `Gagal Debet (Dana Talangan)`, `BAYAR_SENDIRI` -> `Piutang Bergulir`, `SISA_KLIRING` -> `Sisa Kliring`), badge `Batas Waktu` (kuning `<= 7` hari / merah `overdue`), badge `Angsuran ke-(n+1)`, input nominal bebas `1 <= payAmount <= totalDue`, tombol cepat `"Lunasi Penuh"`, dan menonaktifkan preview FIFO bulanan (`computeFifoPreview`) untuk item Mesin 3.
- `src/pages/admin/PengajuanPinjaman.tsx` — Memformat dropdown jenis pinjaman dengan `formatLoanTypeDisplayName(lt)` sehingga `BSSIPA` tampil sebagai `"Bayar Sendiri (Berjadwal/Markup)"` (tetap Mesin 1), menambahkan opsi sentinel `"Pinjaman Bayar Sendiri (Piutang Bergulir)"` (`'BAYAR_SENDIRI'`) tanpa duplikasi entri master lama, menghapus special-case `BAYAR_SENDIRI` Mesin 1 serta memblokirnya di `submitLoanApplication`, dan mengalihkan mode `BAYAR_SENDIRI` sepenuhnya ke Mesin 3 (`getRealtimeMemberFlexibleCredits`, simulasi `Sisa Lama + Pencairan Baru = Total Baru`, input wajib manual `due_date` tanpa silent default, panel React **Admin Overdue Override**, `addFlexibleCredit`, serta panel **Kelola & Angsuran ke-n** dengan `payFlexibleCreditInstallment` + tombol `"Lunasi Penuh"` dan `"Batalkan Angsuran"` melalui wrapper aman `useOptionalFeedback()` / `showConfirm` dan fallback inline React).
- `src/components/finance/CashFlowReferenceModal.tsx` — Memperbarui `formatHeaderCategoryLabel` untuk `TALANGAN_GAGAL_DEBET`, `PELUNASAN_GAGAL_DEBET`, `PENCAIRAN_BAYAR_SENDIRI` / `FLEXIBLE_CREDIT_DISBURSEMENT`, `ANGSURAN_BAYAR_SENDIRI` / `FLEXIBLE_CREDIT_REPAYMENT`, `PELUNASAN_BON_TOKO`, dan `PELUNASAN_SISA_KLIRING` (tanpa istilah `"Gagal Debet"` di luar `DANA_TALANGAN`), serta memperbarui `buildSubsidiarySummaryRows` dan tampilan breakdown `FAILED_DEBIT_DETAIL`, `store_credit_payment`, `loan_disbursement`, dan `loan_installment` Mesin 3 untuk menampilkan informasi anggota, jenis piutang Mesin 3, `Batas Waktu (due_date)`, dan progres `Angsuran ke-n` / `Penambahan ke-n`.

## Verification
- `npx tsc --noEmit`: ✅ Exit 0
- `Select-String -Path 'src/pages/admin/SetoranPage.tsx','src/pages/admin/PengajuanPinjaman.tsx','src/components/finance/CashFlowReferenceModal.tsx' -Pattern '\b(alert|confirm|prompt)\s*\('`: ✅ Clean (0 matches)
- `Select-String -Path 'src/pages/admin/SetoranPage.tsx','src/pages/admin/PengajuanPinjaman.tsx','src/components/finance/CashFlowReferenceModal.tsx' -Pattern 'Gagal Debet|audit_logs'`: ✅ 0 `audit_logs`; `"Gagal Debet"` hanya pada `DANA_TALANGAN` / `FAILED_DEBIT_DETAIL`
- `npx vitest run src/pages/admin/SetoranPage.test.tsx`: ✅ 1 file, 2/2 tests passed
- `npx vitest run src/components/finance/CashFlowReferenceModal.test.tsx`: ✅ 1 file, 21/21 tests passed
- `npx vitest run src/pages/admin/laporan-keuangan/index.test.tsx`: ✅ 1 file, 98/98 tests passed
- `npx vitest run src/pages/admin/PengajuanPinjaman.test.tsx`: 67/68 passed (1 obsolete Phase 117 `BAYAR_SENDIRI` label assertion at lines 1782-1784)

## Deferred
- **Wave 6 UI Test Updates (`118-15-PLAN.md`)**: `src/pages/admin/PengajuanPinjaman.test.tsx:1782-1784` masih memuat asersi label lama Phase 117 (`'Bayar Sendiri (Mandiri)'` / `'BAYAR_SENDIRI (Pembayaran Mandiri)'`) dan sengaja tidak diubah karena berada di luar `files_modified` rencana `118-12-PLAN.md` (dijadwalkan pada `118-15-PLAN.md`).
- **Receipt Journal Counterpart untuk `flexible_credit` di `SetoranReceiptModal`**: `src/utils/journalAccountMapper.ts:824-860` menjumlahkan `savingsTotal + loanTotal` sehingga kwitansi dengan item `flexible_credit` murni jatuh ke fallback `"Kewajiban Simpanan Anggota"` di preview voucher kwitansi — berada di luar `files_modified` rencana `118-12-PLAN.md`.
