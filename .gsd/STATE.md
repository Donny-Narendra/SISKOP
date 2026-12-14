## Current Position
- **Phase**: 118 (3-Engine Fase 4) — Cutover Mesin 3: Piutang Bergulir (`flexible_credits`: BON_TOKO, DANA_TALANGAN, BAYAR_SENDIRI, guard SISA_KLIRING, manual due_date, overdue Admin override, Angsuran ke-n, cache lokal)
- **Task**: Planning complete (16 plans, 7 waves: 118-1 … 118-16)
- **Status**: Ready for execution

## Last Session Summary
Phase 117 (3-Engine Fase 3 — Cutover Mesin 1: Pinjaman Berjadwal) is complete and verified (12/12 plans, 161/161 Vitest files / 2.250 tests, 5/5 local D1 E2E scenarios, Rp 0 reconciliation). Phase 118 (3-Engine Fase 4 — Cutover Mesin 3: Piutang Bergulir) is now fully planned across 16 atomic plans in 7 waves:
- **Artifacts**: `.gsd/phases/118/PHASE-BRIEF.md`, `.gsd/phases/118/RESEARCH.md`, and `.gsd/phases/118/118-1-PLAN.md` through `118-16-PLAN.md`.
- **Locked Decision (`BAYAR_SENDIRI` vs `BSSIPA`)**: `BAYAR_SENDIRI` routes to Mesin 3 (`flexible_credits`) only, and `POST /api/loans` rejects `loan_type = 'BAYAR_SENDIRI'` with `400 Bad Request`. `BSSIPA` stays an untouched Mesin 1 product, relabeled in UI as `"Bayar Sendiri (Berjadwal/Markup)"` to distinguish it from `"Pinjaman Bayar Sendiri (Piutang Bergulir)"`.

## Next Steps
1. `/execute 118`
2. Catatan Audit Fase 5: Perluasan CHECK constraint `anggota.membership_status` & `monthly_member_summaries.member_status` untuk menerima `'RESIGNED_DEBT'` dilakukan dengan table-rebuild aman (`PRAGMA foreign_keys = OFF`) pada migrasi Fase 5.
3. JANGAN terapkan migrasi `0014`–`0017` ke `--remote` sebelum ada persetujuan eksplisit user.
