## Current Position
- **Phase**: 125 — Quick-Add Barang Cepat (`QuickAddProductModal`) di `/admin/kasir`, Atomic Delta Sync `products`, & Verifikasi `Perlu Cek Modal` di `/admin/produk`
- **Task**: Planning complete (`3` plans across `3` waves: `125-1`..`125-3`)
- **Status**: Ready for execution (`/execute 125`)

## Last Session Summary
Phase 125 direncanakan berdasarkan audit *Search-First* kode aktual (`QuickAddProductModal.tsx`, `ProductSearchInput.tsx`, `src/pages/pos/index.tsx`, dan `ManajemenProduk.tsx` sudah ada sebagian besar):
- **Gap utama yang ditemukan**:
  1. `functions/api/products/index.ts` masih memanggil `writeAuditLog` pada single `POST` dan belum menyertakan `bumpSyncVersionStmt(env.DB, 'products')` di dalam `env.DB.batch([...])`.
  2. `409 Conflict` duplicate SKU belum mengembalikan `existing_product`, dan `GET /api/products` baru mengenal `missing_buy_price=1` (belum ada alias `need_cost_check=1`).
  3. `QuickAddProductModal.tsx` belum memiliki listener `Escape`, dropdown opsional `Kategori`, atribut Opsi B `data-origin-static="true"`, dan ekstraksi `quickCreateProduct` ke `src/services/productService.ts`.
  4. `src/components/pos/QuickAddProductModal.test.tsx` belum tersedia.

Phase 124 sebelumnya selesai penuh (`10/10` must-haves PASS — `.gsd/phases/124/VERIFICATION.md`; 0 migrasi D1 baru; `--remote` migrations `0014`–`0020` awaiting explicit user approval).

## Next Steps
1. **Review & Persetujuan Migrasi `--remote`**: Migrasi `0014`–`0020` saat ini baru diterapkan pada `siskop-db --local` dan **DILARANG** dijalankan ke `--remote` sebelum ada persetujuan eksplisit user.
2. **Masa Tenggang Arsip Legacy (*Read-Only*)**: Seluruh tabel legacy (`deposit_transactions`, `loan_schedules`, `loan_repayments`, `loan_installments`, `store_credit_*`, `failed_debits*`) dipertahankan utuh sebagai arsip *read-only* (0 `DROP TABLE`) melewati minimal **1 siklus Tutup Bulan penuh** pasca cutover sebelum pertimbangan pembersihan permanen.
3. Setelah disetujui user, lakukan backup D1 produksi sebelum menerapkan migrasi serta backfill terverifikasi ke `--remote`.
