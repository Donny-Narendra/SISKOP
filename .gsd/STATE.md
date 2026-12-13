## Current Position
- **Phase**: 115 (3-Engine Fase 1) — Fondasi Arsitektur 3 Mesin "1 Baris + JSON", Skema Aditif D1 (`--local`), Pure Calculation Engines, & Backfill Rekonsiliasi Rp 0 (completed)
- **Task**: All 3 waves complete and verified (158/158 test files, 2161 tests PASS, Rp 0 reconciliation PASS, Vite build PASS)
- **Status**: Verified — Siap menuju Fase 2 (Cutover Mesin 2 — Simpanan `member_deposits`)

## Last Session Summary
Phase 115 (3-Engine Fase 1) executed and verified:
- **Wave 1**: Master Roadmap 5 Fase terkunci di `.gsd/THREE_ENGINE_ROADMAP.md` & `.gsd/ROADMAP.md`; migrasi aditif `migrations/0017_three_engine_schema_expand.sql` diterapkan pada `siskop-db --local` ONLY (ekspansi `loans`, `deposit_types.usage_mode`, `member_deposits`, tabel baru `flexible_credits` + partial unique index, tabel baru `member_settlements`, dan seed `sync_versions` untuk `active_loans`, `member_deposits`, `flexible_credits`); whitelist `functions/lib/syncVersion.ts` diperbarui beserta unit test.
- **Wave 2**: 3 pure TypeScript calculation engines (`src/shared/engines/loanScheduleEngine.ts`, `depositSummaryEngine.ts`, `flexibleCreditEngine.ts`) + 11 skenario unit test Vitest lulus 100% (tenor 200 bulan, paralel 2 jenis pinjaman, FIFO + cancel pembayaran, Top-Up 176 termin dalam 1 entri rentang, pruning arsip tahunan, POS Belanja saldo Rp 0 tetap `paid: true`, Pencairan Lebaran 100% + cancel, akumulasi piutang bergulir + overdue Admin override, Angsuran ke-n hingga `PAID`, blokir keras `SISA_KLIRING`).
- **Wave 3**: Utilitas backfill idempoten `--local` only (`scripts/backfill-three-engines.mjs`) dengan dirty-check `WHERE`, 0 writes ke `audit_logs`, guard tolak `--remote`, dan Gerbang Rekonsiliasi Otomatis selisih **Rp 0** (`loans`, `member_deposits:WAJIB` Rp 150.000, `BON_TOKO`, `DANA_TALANGAN`).
- Verifikasi akhir: `npx tsc --noEmit`, `npx tsc -p functions/tsconfig.json --noEmit`, `npx vitest run` (158/158 files, 2161 tests), dan `npm run build` semuanya exit code 0.

## Next Steps
1. Lanjutkan ke **Fase 2 (Phase 116 — Cutover Mesin 2: Simpanan `member_deposits`)**: migrasi setoran batch + **cancel pembayaran**, pemakaian POS Belanja atomik (0 baris `cash_flow`), Pencairan Massal Lebaran 100% + cancel pencairan, dan cache lokal `member_deposits`.
2. Catatan Audit Fase 5: Perluasan CHECK constraint `anggota.membership_status` & `monthly_member_summaries.member_status` untuk menerima `'RESIGNED_DEBT'` dilakukan dengan table-rebuild aman (`PRAGMA foreign_keys = OFF`) pada migrasi Fase 5.
3. JANGAN terapkan migrasi `0014`–`0017` ke `--remote` sebelum ada persetujuan eksplisit user.
