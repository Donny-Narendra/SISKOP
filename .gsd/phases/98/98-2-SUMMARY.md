---
phase: 98
plan: 2
completed_at: 2026-11-30T17:06:00+07:00
duration_minutes: 12
---

# Summary: Plan 98.2 — Mesin Estafet Bulanan (*Roll-Forward*), Snapshot Per Anggota, Validasi Urutan & Cascade Refresh

## Results
- 3/3 tasks completed
- All verifications passed (`npx tsc --noEmit` exit code 0, `9/9` tests passed in `src/services/monthlyClosingService.test.ts`, and `17/17` tests passed across `monthlyClosingService.test.ts`, `yearEndClosingPdf.test.ts`, and `TutupBuku.test.tsx`)

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Implement Incremental Roll-Forward & Per-Member Snapshot Engine in `calculateMonthlySnapshot` | `d4b1acb6` | ✅ |
| 2 | Implement `getMonthlyMemberSummaries`, Sequential Validation, Batch Upsert, Cascade Refresh & Remove Audit Log Writes | `01196d18` | ✅ |
| 3 | Update & Expand Unit Tests in `src/services/monthlyClosingService.test.ts` | `a1652fea` | ✅ |

## Deviations Applied
None — executed as planned.

## Files Changed
- `src/services/monthlyClosingService.ts` — Mengubah `calculateMonthlySnapshot(year, month)` menjadi mesin estafet bulanan (*Incremental Roll-Forward*) yang memuat arsip `prevClosing` (`M-1` atau Desember `Y-1` untuk Januari dengan reset YTD ke bulan 1) beserta `monthly_member_summaries`, menerapkan guard fallback aman untuk arsip legacy pra-Phase-98 dan bootstrap pra-arsip, mengimplementasikan siklus anggota `RESIGNED` (resolusi tanggal kliring 5 tingkat, strip prefix NRP `(lama X) `, sintesis mutasi keluar simpanan/piutang agar saldo akhir kliring `Rp 0` di bulan kliring dan hilang di bulan `M+1`), merekonsiliasi pinjaman (`paid_off`/`completed` historis, `TOPUP_COMPENSATION` di `paid_loan` namun dikecualikan dari margin SHU, deduplikasi `SALDO_AWAL` vs `SALDO_AWAL_MIGRASI` via `filterRedundantLegacySaldoAwalRepayments`), menyelesaikan `store_credit_payments` lintas bulan lewat `fetchInChunks('sales', 'id, member_id', 'id', missingSaleIds, 250)`, mengekspor `getMonthlyMemberSummaries`, menegakkan validasi urutan pengesahan bulan (`Harap sahkan Rekap Akhir Bulan {Nama Bulan M-1}...`), menyimpan 6 kolom YTD/opname (dengan fallback `isMissingColumnErr`), menyimpan `monthly_member_summaries` dalam chunk 250 baris + pembersihan baris basi, menjalankan *Soft Archive Cascade Refresh* berantai ke `M+1..12` sambil menjaga notulensi masing-masing bulan tetap utuh, dan menghapus total seluruh impor serta penulisan ke `public.audit_logs`.
- `src/services/monthlyClosingService.test.ts` — Memperbarui `createTableMock` untuk mendukung `delete`, `lt`, `gt`, `neq`, `not`, `maybeSingle`, `single` dan mencatat payload operasi; menambahkan helper `createStatefulMockDb`; memperbarui uji `saveMonthlyClosing` untuk memverifikasi batch upsert chunk-250 dan **0 penulisan ke `audit_logs`** (`expect(mockInsertAuditLog).not.toHaveBeenCalled()` dan `expect(mockFrom).not.toHaveBeenCalledWith('audit_logs')`); serta menambahkan 6 skenario pengujian baru (Roll-Forward Okt->Nov & Januari reset YTD, fallback legacy pra-Phase-98, kliring `RESIGNED` lintas bulan, rekonsiliasi `TOPUP_COMPENSATION` + `paid_off` historis + `SALDO_AWAL_MIGRASI` + `store_credit_payments` lintas bulan, validasi urutan bulan, dan *Soft Archive Cascade Refresh* dengan pembersihan baris basi & pelestarian notulensi).

## Verification
- Task 1 TypeScript check (`npx tsc --noEmit`): ✅ Passed (exit code 0)
- Task 1 baseline Vitest (`npx vitest run src/services/monthlyClosingService.test.ts`): ✅ Passed (`3/3` tests)
- Task 2 audit_logs check (`Select-String -Path src/services/monthlyClosingService.ts -Pattern "auditService|insertAuditLog|audit_logs"`): ✅ Passed (0 imports/writes to `auditService` or `audit_logs`)
- Task 2 TypeScript check (`npx tsc --noEmit`): ✅ Passed (exit code 0)
- Task 3 Vitest run (`npx vitest run src/services/monthlyClosingService.test.ts`): ✅ Passed (`9/9` tests, 0 failed, 0 skipped)
- Final TypeScript check (`npx tsc --noEmit`): ✅ Passed (exit code 0)
- Related test regression check (`npx vitest run src/services/monthlyClosingService.test.ts src/pages/admin/TutupBuku.test.tsx src/utils/yearEndClosingPdf.test.ts`): ✅ Passed (`3 passed (3)` files, `17 passed (17)` tests)

## Must-Haves Check
- [x] `calculateMonthlySnapshot` mengembalikan `memberSummaries` dan `rollForwardSource` dengan rekonsiliasi 100% terhadap total neraca & SHU Halaman 1.
- [x] `saveMonthlyClosing` memvalidasi urutan bulan, menyimpan `monthly_member_summaries` dalam chunk 250, menjalankan *Soft Archive Cascade Refresh* `M+1..12`, dan tidak menulis ke `public.audit_logs`.
- [x] `src/services/monthlyClosingService.test.ts` lulus 100% termasuk seluruh skenario edge case.
