---
phase: 98
plan: 6
completed_at: 2026-11-30T17:12:00+07:00
duration_minutes: 5
---

# Summary: Plan 98.6 — Integrasi Estafet Saldo Kas Awal dari Arsip `monthly_closings` di `/admin/laporan-keuangan`

## Results
- 2/2 tasks completed
- All verifications passed (`npx tsc --noEmit` exit code 0, `73/73` tests passed in `src/pages/admin/laporan-keuangan/index.test.tsx`)

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Implement M-1 `monthly_closings` Carry-Forward Lookup & Sync Indicator Badge in `laporan-keuangan/index.tsx` | `e18322ba` | ✅ |
| 2 | Add Regression Unit Tests for Archive Carry-Forward & Fallback in `laporan-keuangan/index.test.tsx` | `798d965b` | ✅ |

## Deviations Applied
None — executed as planned.

## Files Changed
- `src/pages/admin/laporan-keuangan/index.tsx` — Mengimpor `getMonthNameId` dari `../../../services/monthlyClosingService`; memperluas `CashFlowData` dengan properti opsional `openingBalanceSource` dan `openingBalanceArchive`; menambahkan `PriorMonthlyClosingArchive`, `resolvePriorMonthlyClosingPeriod`, serta `fetchApprovedMonthlyClosingForPriorMonth` dengan guard defensif terhadap mock Supabase parsial (`typeof q?.eq === 'function'`, `typeof q?.maybeSingle === 'function'`, fallback `fetchAllPaginatedSafe(() => q)` dalam `try/catch`); memperbarui `getCashFlowReport` agar memakai `closing_cash_balance` arsip `M-1` (termasuk lintas tahun Jan -> Des `Y-1`) dan melewati `fetchPriorCashFlowRows`/`fetchPriorSalesRows` saat arsip ditemukan dengan fallback mulus ke `live_scan` saat tidak tersedia; serta menambahkan badge emerald `data-testid="vault-archive-sync-badge"` (`Tersinkron Arsip ...`) di kartu KPI `Saldo Kas Bersih Brankas` dan `data-testid="cashflow-opening-archive-badge"` (`Arsip ...`) di baris `SALDO-AWAL`.
- `src/pages/admin/laporan-keuangan/index.test.tsx` — Menambahkan blok `describe('Phase 98: Monthly Closings Carry-Forward & Archive Sync Badge', ...)` yang terisolasi (tanpa mengubah `createStatefulMockFrom` global) untuk menguji `resolvePriorMonthlyClosingPeriod`, Carry-Forward Hit (`2026-11-01..2026-11-30` termasuk bukti `.lt` pada `cash_flow`/`sales` tidak dipanggil), Cross-Year Januari Hit (`2027-01-01..2027-01-31` -> `(2026, 12)`), Non-Day-1 Bypass (`2026-11-15`), fallback mulus pada `monthly_closings` kosong maupun mock parsial `.select().range()` tanpa `.eq()`/`.maybeSingle()`, serta rendering UI SSR untuk `vault-archive-sync-badge` dan `cashflow-opening-archive-badge`.

## Verification
- Task 1 TypeScript check (`npx tsc --noEmit`): ✅ Passed (exit code 0)
- Task 1 Vitest run (`npx vitest run src/pages/admin/laporan-keuangan/index.test.tsx`): ✅ Passed (`68/68` tests)
- Task 2 TypeScript check (`npx tsc --noEmit`): ✅ Passed (exit code 0)
- Task 2 Vitest run (`npx vitest run src/pages/admin/laporan-keuangan/index.test.tsx`): ✅ Passed (`73/73` tests, 0 failed, 0 skipped)

## Must-Haves Check
- [x] `getCashFlowReport` membaca `closing_cash_balance` dari `monthly_closings` `M-1` saat `startDate` berformat `YYYY-MM-01` (termasuk lintas tahun Jan -> Des `Y-1`), tanpa mematahkan mock parsial test existing.
- [x] Fallback otomatis ke `live_scan` saat tanggal bukan hari ke-1 atau arsip `M-1` belum disahkan.
- [x] Badge sinkronisasi arsip tampil di KPI `Saldo Kas Bersih Brankas` (`vault-archive-sync-badge`) & baris `SALDO-AWAL` (`cashflow-opening-archive-badge`).
