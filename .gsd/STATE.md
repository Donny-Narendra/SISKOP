## Current Position
- **Phase**: 124 — Refactor `/admin/audit-orphan` Menjadi Alat Diagnostik On-Demand "Cek Konsistensi 3 Mesin (Pra-RAT)" (0 Legacy Scans, 0 Auto-Scan, SARGable per Tahun Fiskal)
- **Task**: All `2/2` plans executed & verified (`124-1`..`124-2` complete)
- **Status**: ✅ Complete & Verified (`10/10` must-haves PASS — `.gsd/phases/124/VERIFICATION.md`; 0 migrasi D1 baru; `--remote` migrations `0014`–`0020` awaiting explicit user approval)

## Last Session Summary
Phase 124 selesai penuh across `2` plans (`2` waves, `6/6` atomic tasks) dan lulus verifikasi independen `10/10` must-haves PASS (`.gsd/phases/124/VERIFICATION.md`):
- **Wave 1 (`124-1`, commits `83e67a2f`, `cabb3804`, `8de7ee43`, `a9b7cbcb`)**: Refactor backend `functions/api/audit-orphan/*` menjadi scanner konsistensi 3 Mesin SARGable per tahun fiskal (`engine1_loans`, `engine2_deposits`, `engine3_flexible_credits`, `cash_flow_integrity`), 0 referensi tabel legacy & `audit_logs`, verifikasi `EXPLAIN QUERY PLAN` `--local` (`SEARCH ... USING INDEX`), & backend Vitest suite.
- **Wave 2 (`124-2`, commits `f1ef74fc`, `8e21fb79`, `bb0d6d42`, `b017d81a`)**: Upgrade `src/services/orphanAuditService.ts`, UI on-demand `src/pages/admin/AuditDataOrphan.tsx` ("Cek Konsistensi 3 Mesin (Pra-RAT)", 0 auto-scan saat mount, pewarnaan 3 lapisan Opsi B, 0 `window.alert`/`window.confirm`), penyelarasan label sidebar + shortcut di `/admin/laporan-keuangan` & `/admin/tutup-buku`, unit test frontend, & 5 gerbang verifikasi empiris penuh lulus 100%.

## Next Steps
1. **Review & Persetujuan Migrasi `--remote`**: Migrasi `0014`–`0020` saat ini baru diterapkan pada `siskop-db --local` dan **DILARANG** dijalankan ke `--remote` sebelum ada persetujuan eksplisit user.
2. **Masa Tenggang Arsip Legacy (*Read-Only*)**: Seluruh tabel legacy (`deposit_transactions`, `loan_schedules`, `loan_repayments`, `loan_installments`, `store_credit_*`, `failed_debits*`) dipertahankan utuh sebagai arsip *read-only* (0 `DROP TABLE`) melewati minimal **1 siklus Tutup Bulan penuh** pasca cutover sebelum pertimbangan pembersihan permanen.
3. Setelah disetujui user, lakukan backup D1 produksi sebelum menerapkan migrasi serta backfill terverifikasi ke `--remote`.
