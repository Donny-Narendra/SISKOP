## Current Position
- **Phase**: 118 (3-Engine Fase 4) — Cutover Mesin 3: Piutang Bergulir (`flexible_credits`: BON_TOKO, DANA_TALANGAN, BAYAR_SENDIRI, guard SISA_KLIRING, manual due_date, overdue Admin override, Angsuran ke-n, cache lokal)
- **Task**: 16/16 plans complete (Waves 1–7: `118-1` … `118-16`)
- **Status**: ✅ Complete & Verified (`6/6` must-haves PASS — `.gsd/phases/118/VERIFICATION.md`)

## Last Session Summary
Phase 118 (3-Engine Fase 4 — Cutover Mesin 3: Piutang Bergulir) selesai 100% across 16 plans in 7 waves:
- **Engine 3 & D1 Core (`118-1`..`118-3`)**: Ekstensi pure engine `flexibleCreditEngine.ts`, helper `functions/lib/flexibleCreditEngineD1.ts` (dirty-check `WHERE`, kas konsolidasi, `verifyOverdueAdminOverride`), cache `masterSyncCache` (`'flexible_credits'`), service `flexibleCreditService.ts`, serta endpoint `/api/flexible-credits/*` (`GET`, `POST`, `installments`, `cancel_installment` + guard `409` & `SISA_KLIRING` `400`).
- **Backend Cutover (`118-4`..`118-6`)**: Cutover `pos/checkout.ts` (`BON_TOKO`, wajib `credit_due_date`, 0 `cash_flow` bon, 0 bump `sync_versions`), adapter `/api/store-credit/*` & `/api/failed-debits/*` (0 `audit_logs`, 0 tulis tabel legacy), `audit-orphan/scan.ts`, `reports/financial.ts`, `fiscalMonthlySummary.ts`, `monthly-closing/preview.ts`, `dashboard.ts`, `year-end/index.ts`, dan penolakan `BAYAR_SENDIRI` `400` di `POST /api/loans` (`BSSIPA` tetap Mesin 1 dengan label `"Bayar Sendiri (Berjadwal/Markup)"`).
- **Frontend & Backfill (`118-7`..`118-16`)**: Cutover seluruh service & UI (POS `SplitPaymentModal`/`POSPage`, `BukuBesarBonToko`, `BayarBonModal`, `StoreCreditScheduleModal`, `GagalDebet`, `FailedDebitDetailModal`, `SetoranPage`, `PengajuanPinjaman`, `CashFlowReferenceModal`), adaptasi `scripts/backfill-three-engines.mjs`, 162/162 berkas Vitest (2.279 tests), serta 6/6 skenario live local D1 E2E (`wrangler pages dev dist --local --port 8788` + `siskop-db --local`) di `.gsd/phases/118/E2E-REPORT.md` dengan selisih rekonsiliasi **Rp 0**.

## Next Steps
1. `/plan 119` — Rencanakan & eksekusi **Phase 119 (3-Engine Fase 5)** (Kliring Atomik, `RESIGNED_DEBT`, SHU Tahun Berjalan, & Archive).
2. Catatan Audit Fase 5: Perluasan CHECK constraint `anggota.membership_status` & `monthly_member_summaries.member_status` untuk menerima `'RESIGNED_DEBT'` dilakukan dengan table-rebuild aman (`PRAGMA foreign_keys = OFF`) pada migrasi Fase 5.
3. JANGAN terapkan migrasi `0014`–`0017` ke `--remote` sebelum ada persetujuan eksplisit user.
