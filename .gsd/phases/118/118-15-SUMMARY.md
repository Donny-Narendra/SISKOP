---
phase: 118
plan: 15
completed_at: 2026-12-14T11:35:26+07:00
duration_minutes: 5
---

# Summary: Plan 118.15 — Pembaruan Suite Vitest UI Komponen POS, Bon Toko, & Pengajuan `BAYAR_SENDIRI`

## Results
- 2 tasks completed
- All verifications passed (`118/118` tests across all 6 UI test suites, `npx tsc --noEmit` exit 0)

## Tasks Completed
| Task | Description | Commit | Status |
| --- | --- | --- | --- |
| 1 | Perbarui `SplitPaymentModal.test.tsx` & `src/pages/pos/index.test.tsx` | `5360eb1f` | ✅ |
| 2 | Perbarui `PengajuanPinjaman.test.tsx`, `BukuBesarBonToko.test.tsx`, `BayarBonModal.test.tsx`, & `StoreCreditScheduleModal.test.tsx` | `3be4b470` | ✅ |

## Deviations Applied
None — executed as planned.

## Files Changed
- `src/components/pos/SplitPaymentModal.test.tsx` — Mengganti pengujian tenor lama (`1..12 Bln`, `calculateStoreCreditSimulation`, `Proyeksi Usia Lunas`) dengan verifikasi `calculateFlexibleCreditAccumulationPreview`, ringkasan akumulasi Bon Toko Mesin 3 (`Sisa Bon Sebelumnya`, `Tambahan Bon Nota Ini`, `Total Akumulasi Bon Baru`), input wajib manual `due_date` tanpa tanggal default, indikator `Jatuh Tempo` / `TERLAMBAT / OVERDUE`, banner merah overdue serta form React Admin Overdue Override (`Email Admin` + `Password Admin` + `Alasan` untuk operator; alasan-saja untuk admin; penanganan `overdueServerError` `409`).
- `src/pages/pos/index.test.tsx` — Memverifikasi `getMemberFinancials` menjaga field Mesin 3 (`bonBerjalan`, `bonDueDate`, `isBonOverdue`, `activeFlexibleCredit`), serta menguji `executePosCheckoutWithRefresh` meneruskan `creditDueDate`, menangani `409 OVERDUE_ADMIN_APPROVAL_REQUIRED`, mengulang checkout dengan `adminOverrideAuth`, dan tetap bebas dari reload storm `flexible_credits`.
- `src/pages/admin/PengajuanPinjaman.test.tsx` — Memverifikasi label dropdown `BSSIPA` (`Bayar Sendiri (Berjadwal/Markup)`) tetap berjalan pada Mesin 1 (`Tenor (Bulan)` / `Simulasi & Kelayakan`), sedangkan `BAYAR_SENDIRI` (`Pinjaman Bayar Sendiri (Piutang Bergulir)`) berjalan penuh di Mesin 3 (akumulasi saldo berjalan, input wajib manual `due_date`, panel persetujuan overdue React, `Angsuran ke-n` & `Batalkan Angsuran`, guard `submitLoanApplication` menolak `BAYAR_SENDIRI` tanpa memanggil `/api/loans`, serta bebas istilah `Gagal Debet`).
- `src/pages/admin/BukuBesarBonToko.test.tsx` — Menyelaraskan test layout, tombol aksi (`Bayar Angsuran Bon`, `Siklus & Angsuran ke-n`), tab switcher (`Siklus & Angsuran Bon Toko` vs `Mutasi Buku Besar Bon`), kolom tabel Mesin 3 (`Akumulasi Utang`, `Total Terbayar`, `Sisa Utang`, `Progres Angsuran`, `Batas Waktu`), toggle cakupan siklus, dan isolasi dari `/admin/loan-matrix` maupun istilah `Gagal Debet`.
- `src/components/pos/BayarBonModal.test.tsx` — Menyelaraskan mock ke `payStoreCreditInstallment` & `getMemberUnpaidStoreCreditSummary`, memverifikasi label `Angsuran ke-n`, tampilan `Batas Waktu` / `Overdue`, input nominal bebas, tombol `Lunasi Penuh`, dan ketiadaan istilah `Gagal Debet`.
- `src/components/pos/StoreCreditScheduleModal.test.tsx` — Menyelaraskan mock siklus Mesin 3 (`additions`, `installments`, `overdue_override`), memverifikasi ringkasan siklus (`Akumulasi Utang`, `Total Terbayar`, `Sisa Utang`, `Progres Angsuran`, `Batas Waktu`), form `Pembayaran Cepat — Angsuran ke-(n+1)`, tombol `Lunasi Penuh`, riwayat penambahan & angsuran beserta tombol `Batalkan Angsuran`, tema kontras gelap, dan isolasi dari `loan-matrix` maupun `Gagal Debet`.

## Verification
- `npx vitest run src/components/pos/SplitPaymentModal.test.tsx src/pages/pos/index.test.tsx`: ✅ Passed (`2 files`, `31 tests`)
- `npx vitest run src/pages/admin/PengajuanPinjaman.test.tsx src/pages/admin/BukuBesarBonToko.test.tsx src/components/pos/BayarBonModal.test.tsx src/components/pos/StoreCreditScheduleModal.test.tsx`: ✅ Passed (`4 files`, `87 tests`)
- `npx vitest run src/components/pos/SplitPaymentModal.test.tsx src/pages/pos/index.test.tsx src/pages/admin/PengajuanPinjaman.test.tsx src/pages/admin/BukuBesarBonToko.test.tsx src/components/pos/BayarBonModal.test.tsx src/components/pos/StoreCreditScheduleModal.test.tsx`: ✅ Passed (`6 files`, `118 tests`)
- `npx tsc --noEmit`: ✅ Passed (exit 0)
