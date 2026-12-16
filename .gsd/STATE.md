## Current Position
- **Phase**: 121 — Shared `IndexedDB` Cache + Delta Sync & In-Place Row Patching pada Halaman Manajemen Pembelian (`/admin/pembelian`)
- **Task**: Planning complete (`3` plans across `3` waves: `121-1-PLAN.md`..`121-3-PLAN.md`, `plan-checker` PASS)
- **Status**: Ready for execution (`/execute 121`)

## Last Session Summary
Phase 121 selesai direncanakan dengan riset mendalam (`.gsd/phases/121/RESEARCH.md`) dan `3` rencana eksekusi atomik (`9` tasks across `3` waves):
- **Plan 121.1 (Wave 1)**: Migrasi lokal `0020_idx_purchases_updated_at.sql` (`--local` only) + whitelist `'purchases'` di `syncVersion.ts`, delta sync `GET /api/products/stock-movements?mode=purchases&updated_after=` + chunked `purchase_items` lookup, dan `POST` payload `updated_products` + `purchase` lengkap dengan 0 `audit_logs` writes.
- **Plan 121.2 (Wave 2)**: Delta sync `'purchases'` & `patchCachedPurchaseRows` in-place di `masterSyncCache.ts`, integrasi `loadSyncedPurchaseHistory` + dual-store restock patching (`'products'` & `'purchases'`) + zero-D1 invoice checks di `purchaseInvoiceService.ts`/`purchaseService.ts`, beserta unit tests Vitest.
- **Plan 121.3 (Wave 3)**: Migrasi `ManajemenPembelian.tsx` ke shared `'products'` & `'purchases'` IndexedDB delta cache, in-place save/edit updates, pewarnaan 3 lapisan Opsi B (`DataOriginScope` per baris `tr` + `DataOriginValue` Ungu Gelap), `ManajemenPembelian.test.tsx`, dan gerbang verifikasi empiris penuh.

## Next Steps
1. Jalankan `/execute 121` untuk mengeksekusi seluruh rencana Phase 121 (`121-1` → `121-2` → `121-3`).
2. **Review & Persetujuan Migrasi `--remote`**: Migrasi `0014`–`0019` (serta `0020` setelah Phase 121 dieksekusi) hanya diterapkan pada `siskop-db --local` dan **DILARANG** dijalankan ke `--remote` sebelum ada persetujuan eksplisit user.
3. **Masa Tenggang Arsip Legacy (*Read-Only*)**: Seluruh tabel legacy (`deposit_transactions`, `loan_schedules`, `loan_repayments`, `loan_installments`, `store_credit_*`, `failed_debits*`) dipertahankan utuh sebagai arsip *read-only* (0 `DROP TABLE`) melewati minimal **1 siklus Tutup Bulan penuh** pasca cutover sebelum pertimbangan pembersihan permanen.
