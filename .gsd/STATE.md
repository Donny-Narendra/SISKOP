## Current Position
- **Phase**: 124 — Refactor `/admin/audit-orphan` Menjadi Alat Diagnostik On-Demand "Cek Konsistensi 3 Mesin (Pra-RAT)" (0 Legacy Scans, 0 Auto-Scan, SARGable per Tahun Fiskal)
- **Task**: Planning complete (`2/2` plans: `124-1-PLAN.md` Wave 1, `124-2-PLAN.md` Wave 2)
- **Status**: Ready for execution (`/execute 124`)

## Last Session Summary
Phase 124 selesai direncanakan across `2` plans (`2` waves, `6` atomic tasks) dan lulus `plan-checker`:
- **Wave 1 (`124-1-PLAN.md`)**: Refactor backend `functions/api/audit-orphan/*` menjadi scanner konsistensi 3 Mesin SARGable per tahun fiskal (`engine1_loans`, `engine2_deposits`, `engine3_flexible_credits`, `cash_flow_integrity`), 0 referensi tabel legacy & `audit_logs`, verifikasi `EXPLAIN QUERY PLAN` `--local`, & backend Vitest suite.
- **Wave 2 (`124-2-PLAN.md`)**: Upgrade `src/services/orphanAuditService.ts`, UI on-demand `src/pages/admin/AuditDataOrphan.tsx` ("Cek Konsistensi 3 Mesin (Pra-RAT)", 0 auto-scan saat mount, pewarnaan 3 lapisan Opsi B, 0 `alert`/`confirm`), penyelarasan label sidebar + shortcut di `/admin/laporan-keuangan` & `/admin/tutup-buku`, unit test frontend, & 5 gerbang verifikasi empiris penuh.

Phase 123 sebelumnya selesai penuh (`10/10` must-haves PASS — `.gsd/phases/123/VERIFICATION.md`).

## Next Steps
1. `/execute 124` — jalankan seluruh plan Phase 124 (`124-1-PLAN.md` Wave 1 → `124-2-PLAN.md` Wave 2).
2. **Review & Persetujuan Migrasi `--remote`**: Migrasi `0014`–`0020` saat ini baru diterapkan pada `siskop-db --local` dan **DILARANG** dijalankan ke `--remote` sebelum ada persetujuan eksplisit user.
3. **Masa Tenggang Arsip Legacy (*Read-Only*)**: Seluruh tabel legacy (`deposit_transactions`, `loan_schedules`, `loan_repayments`, `loan_installments`, `store_credit_*`, `failed_debits*`) dipertahankan utuh sebagai arsip *read-only* (0 `DROP TABLE`) melewati minimal **1 siklus Tutup Bulan penuh** pasca cutover sebelum pertimbangan pembersihan permanen.
