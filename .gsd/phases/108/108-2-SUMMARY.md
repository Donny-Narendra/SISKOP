---
phase: 108
plan: 2
completed_at: 2026-12-11T09:20:00+07:00
duration_minutes: 9
---

# Summary: Engine `dashboardMetrics.ts`, Endpoint `/api/admin/dashboard-summary`, & Wiring Mutasi Backend

## Results
- 3 tasks completed (`108-2-PLAN.md` Wave 2)
- `functions/lib/dashboardMetrics.ts` dan `functions/api/admin/dashboard-summary.ts` dibangun menggunakan True Upsert (`INSERT INTO dashboard_metrics ... ON CONFLICT(id) DO UPDATE SET ...`), zero `INSERT OR REPLACE`, serta read-only 1 Row Read / 0 Row Writes pada `GET /api/admin/dashboard-summary`
- Seluruh 28 endpoint mutasi POS, inventori, pinjaman, simpanan, anggota, kliring, reset sistem, dan endpoint sekunder terhubung ke update incremental zero-scan di dalam `env.DB.batch()` atau `safeRecalculateDashboardMetrics(env.DB)`
- `functions/api/dashboard.ts` dipertahankan utuh (0 perubahan) untuk kompatibilitas `?action=backup` dan caller lama

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Buat `functions/lib/dashboardMetrics.ts` dan endpoint `functions/api/admin/dashboard-summary.ts` | `d0da19d0` | ✅ |
| 2 | Pasang sinkronisasi metrik incremental & stok ke endpoint POS dan Inventori | `a4903f09` | ✅ |
| 3 | Pasang sinkronisasi metrik ke endpoint Pinjaman, Simpanan, Anggota, Kliring & Reset Sistem + audit statis | `483ea224` | ✅ |

## Deviations Applied
- **[Rule 1 - Bug] Menutup seluruh mode impor pada `deposits/import.ts` dan `loans/import.ts`**: Selain jalur default di baris akhir `functions/api/deposits/import.ts`, ditemukan 2 jalur `return jsonResponse` lain untuk mode saldo awal dan `matrix_overwrite` yang turut memutasi `member_deposits`/`deposit_transactions`; ketiganya dipasangi `safeRecalculateDashboardMetrics(env.DB)`. Pada `functions/api/loans/import.ts`, pemanggilan recalculation dijaga dengan kondisi `oldLoanIdsToDelete.size > 0 || insertStatements.length > 0`.
- **[Rule 2 - Missing Critical] Chunking pre-read produk pada `pos/parked-notes.ts`**: Query `SELECT ... FROM products WHERE id IN (...)` pada `onRequestPost` ikut di-chunk per 80 ID (selaras dengan `onRequestDelete` dan `onRequestGet`) untuk menjaga batas parameter D1.

## Files Changed
- `functions/lib/dashboardMetrics.ts` — Ekspor `DashboardMetricsRow`, `DashboardSavingsBreakdown`, `DashboardSummaryPayload`, `getTodayWib`, `getCurrentPeriodWib`, `getCurrentYearWib`, `isProductCritical`, `computeCriticalStockDelta`, `recalculateDashboardMetrics` (`ON CONFLICT(id) DO UPDATE`), `buildPosSaleMetricUpdate`, `buildCriticalStockDeltaUpdate`, `buildParkedNotesDeltaUpdate`, `safeRecalculateDashboardMetrics`, `safeRunDashboardStatement`, dan `formatDashboardSummaryResponse` (override `today_pos_revenue: 0` di JSON tanpa write D1 bila `today_date !== todayWib`).
- `functions/api/admin/dashboard-summary.ts` — `onRequestGet` (auth check 401, 1 Row Read `WHERE id = 'default' LIMIT 1`, self-heal 1x hanya saat baris hilang atau `current_period !== currentPeriodWib`, 0 Row Writes pada hari/bulan berjalan) & `onRequestPost` (auth 401 + `requireAdmin` 403, resync manual via `recalculateDashboardMetrics`).
- `functions/api/pos/checkout.ts` — Tambah `min_stock_alert` & `status` pada pre-read, hitung `criticalStockDelta` & `savingsBelanjaDelta`, append `buildPosSaleMetricUpdate` di akhir `buildBatchStatements`.
- `functions/api/pos/parked-notes.ts` — Tambah `buildParkedNotesDeltaUpdate` di batch `onRequestPost` dan `safeRunDashboardStatement(buildParkedNotesDeltaUpdate(...))` setelah mutasi `onRequestDelete` & `onRequestGet?cleanup_expired=true`.
- `functions/api/products/index.ts` — Incremental `buildCriticalStockDeltaUpdate` pada single `POST` bila kritis, reset `critical_stock_count = 0` dalam `batch` pada `delete_all`, serta `safeRecalculateDashboardMetrics` pada `bulk_set_stock` dan Excel upsert.
- `functions/api/products/[id].ts` — Incremental `buildCriticalStockDeltaUpdate` pada `onRequestPut` (plus ekspor `onRequestPatch = onRequestPut`) dan `onRequestDelete` (cabang soft deactivate & hard delete).
- `functions/api/pos/settings.ts`, `functions/api/products/stock-movements.ts`, `functions/api/purchase-returns/index.ts`, `functions/api/purchase-returns/[id]/complete.ts`, `functions/api/stock-opname/tasks.ts` — Panggil `safeRecalculateDashboardMetrics(env.DB)` setelah mutasi stok / pembersihan selesai.
- `functions/api/loans/[id].ts`, `functions/api/loans/[id]/approve.ts`, `functions/api/loans/repayments.ts`, `functions/api/loans/import.ts`, `functions/api/loans/revert-pending.ts` — Panggil `safeRecalculateDashboardMetrics` setelah mutasi pinjaman/angsuran.
- `functions/api/deposits/transactions.ts`, `functions/api/deposits/import.ts`, `functions/api/deposits/lebaran-cycles/execute.ts`, `functions/api/deposits/lebaran-cycles/replay.ts` — Panggil `safeRecalculateDashboardMetrics` setelah mutasi simpanan.
- `functions/api/members/index.ts`, `functions/api/members/[id].ts`, `functions/api/members/batch.ts`, `functions/api/members/migrate.ts`, `functions/api/settlements/process.ts`, `functions/api/system/reset.ts` — Panggil `safeRecalculateDashboardMetrics` setelah mutasi keanggotaan, kliring, atau reset (tanpa memasukkan `dashboard_metrics` ke daftar hapus reset).
- `functions/api/cash-flow/index.ts`, `functions/api/reports/shopping-savings-ledger.ts`, `functions/api/audit-orphan/sync.ts`, `functions/api/year-end/index.ts` — Panggil `safeRecalculateDashboardMetrics` pada reset transaksi keuangan, sinkronisasi orphan POS/angsuran, dan kredit SHU/penyesuaian simpanan tutup buku.

## Verification
- `npx tsc -p functions/tsconfig.json --noEmit` (Task 1, Task 2, Task 3): ✅ Passed (exit code 0, 0 errors)
- Static check `functions/lib/dashboardMetrics.ts` & `functions/api/admin/dashboard-summary.ts` (Task 1): ✅ Passed (`Core singleton files check OK`)
- Static check hook incremental POS & Produk (Task 2): ✅ Passed (`POS & Products incremental hooks verified`)
- Static audit seluruh `.ts` di `functions/` (Task 3): ✅ Passed (`0 INSERT OR REPLACE in functions/`)
- `git diff a4d7b2b6 -- functions/api/dashboard.ts`: ✅ Passed (empty diff; file tetap utuh)
