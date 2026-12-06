# Phase 104 Research — Fase 4 Wave 5: Dashboard, Laporan Keuangan Terpadu, Tutup Bulan Berjenjang, & Tutup Buku RAT (Cloudflare Pages Functions + D1)

**Mode:** `research` (Level 2)  
**Date:** 2026-12-06  
**Scope:** Audit skema D1 aktual (`migrations/0001..0004`), konvensi `functions/lib/*` & Wave 4, pemetaan detail modul Wave 5 (Dashboard, Laporan Keuangan, Tutup Bulan Berjenjang, Tutup Buku RAT/SHU), serta inventaris lengkap seluruh import `supabaseClient` / `@supabase/supabase-js` yang tersisa di `src/`.

---

## 1. Audit Skema D1 Aktual (`migrations/0001..0004`) & Kebutuhan Migrasi `0005`

### 1.1 Verifikasi Tabel & Kolom yang Sudah Ada

| Tabel | Lokasi Migrasi | Status Kolom Kunci untuk Wave 5 |
|---|---|---|
| `anggota` | `migrations/0002_members_savings_loans.sql:12-43` | Lengkap: `id`, `nomor_referensi`, `nrp`, `nama`, `satker`, `tanggal_lahir`, `status` (`aktif`/`nonaktif`), `membership_status` (`ACTIVE`, `RESIGNED`, dll.), `tgl_awal_anggota`, `tgl_keluar_anggota`. |
| `deposit_types` | `migrations/0002_members_savings_loans.sql:54-66` | Lengkap: `id`, `code`, `name`, `frequency_type`, `default_amount`, `can_be_withdrawn`, `is_active`. |
| `member_deposits` | `migrations/0002_members_savings_loans.sql:101-109` + `migrations/0004_member_deposits_balance.sql:3` | Lengkap termasuk kolom `balance INTEGER NOT NULL DEFAULT 0` (ditambahkan di `0004`). |
| `deposit_transactions` | `migrations/0002_members_savings_loans.sql:114-131` | Lengkap: `member_deposit_id`, `amount`, `transaction_type`, `for_month`, `for_year`, `period_month`, `period_year`, `transaction_date`, `payment_method`, `reference_no`, `reference_id`, `description`, `notes`, `created_by`, `created_at`. |
| `loans`, `loan_types`, `loan_schedules`, `loan_repayments` | `migrations/0002_members_savings_loans.sql:145-248` | Lengkap: `loans` punya `refinanced_loan_id`, `topup_settlement_amount`, `principal_amount`, `amount`, `cost_price`, `markup_amount`, `sisa_pinjaman`, `status`, `transaction_date`, `disbursed_at`; `loan_repayments` punya `amount_paid`, `principal_portion`, `margin_portion`, `period_year`, `period_month`, `transaction_date`, `payment_date`, `payment_method`. |
| `sales`, `sale_items` | `migrations/0003_pos_cashflow_closing.sql:234-276` | **Perhatian nama kolom `sale_items`:** D1 hanya memiliki `qty`, `price`, `buy_price`, `subtotal` (**TIDAK ADA** `quantity` maupun `unit_price` seperti skema legacy Supabase yang di-query di `src/pages/admin/laporan-keuangan/index.tsx:2187-2195`). |
| `store_credit_installment_plans`, `store_credit_schedules`, `store_credit_payments` | `migrations/0003_pos_cashflow_closing.sql:296-356` | Lengkap dengan `transaction_date`, `period_year`, `period_month`, `payment_method`. |
| `cash_flow` | `migrations/0003_pos_cashflow_closing.sql:361-375` | Lengkap: `id`, `direction`, `amount`, `category`, `reference_id`, `description`, `transaction_date TEXT NOT NULL DEFAULT (date('now'))`, `created_by`, `created_at`. **Catatan:** insert SHU (`PEMBAGIAN_SHU_RAT`) & koreksi (`KOREKSI_TAHUN_LALU`) wajib mengisi `transaction_date` secara eksplisit (jangan hanya `created_at`). |
| `failed_debits`, `failed_debit_transactions` | `migrations/0003_pos_cashflow_closing.sql:377-419` | Lengkap: `tx_type`, `amount`, `balance_after`, `tx_date`, `period_year`, `period_month`, `transaction_date`. |
| `member_clearance_logs` | `migrations/0003_pos_cashflow_closing.sql:421-436` | Lengkap: `anggota_id`, `settlement_type`, `total_savings`, `total_loans`, `net_amount`, `created_at`. |
| `stock_opname_adjustments` | `migrations/0003_pos_cashflow_closing.sql:182-194` | Lengkap: `qty_in`, `qty_out`, `unit_cost`, `total_value`, `created_at`. |
| `monthly_closings` | `migrations/0003_pos_cashflow_closing.sql:441-488` | **Lengkap 100%** dengan seluruh kolom `balanceExtendedUpsertRow` di `src/services/monthlyClosingService.ts:2751-2804` (`total_failed_debit_receivable`, `unpaid_supplier_debt`, `total_assets`, `total_liabilities`, `initial_capital_and_reserves`, `total_equity`, `total_passiva`, `monthly_opname_impact`, `ytd_*`, notulensi rapat). |
| `monthly_member_summaries` | `migrations/0003_pos_cashflow_closing.sql:490-561` | **Lengkap 100%** untuk semua kolom yang di-upsert di `src/services/monthlyClosingService.ts:2856-2898`. Kolom gagal debet menggunakan nama **`opening_failed_debit`, `new_failed_debit`, `paid_failed_debit`, `closing_failed_debit`** (bukan `closing_gagal_debet` — tidak ditemukan pemakaian `closing_gagal_debet` di codebase). Catatan: `satker` & `nomor_referensi` pada `MonthlyMemberSummaryRecord` (`monthlyClosingService.ts:86-87,626-627`) diisi via `LEFT JOIN anggota` saat query GET, bukan kolom fisik di tabel ini. |
| `shu_member_distributions` | `migrations/0003_pos_cashflow_closing.sql:610-626` | Lengkap untuk semua kolom yang di-insert di `src/services/yearEndClosingService.ts:2255-2265`. |

### 1.2 Gap Skema yang WAJIB Dibuatkan Migrasi Baru `migrations/0005_year_end_rat_adjustments.sql`

Ditemukan **3 gap skema** antara `migrations/0003_pos_cashflow_closing.sql` dan `src/services/yearEndClosingService.ts`:

1. **Tabel `rat_shu_settings` (`migrations/0003_pos_cashflow_closing.sql:563-574`) kekurangan 6 kolom persentase AD/ART Primkoppol** yang ditulis oleh `saveYearEndSettings` (`src/services/yearEndClosingService.ts:944-960`):
   - `member_borrower_pct REAL NOT NULL DEFAULT 25`
   - `member_depositor_pct REAL NOT NULL DEFAULT 20`
   - `management_fund_pct REAL NOT NULL DEFAULT 15`
   - `employee_fund_pct REAL NOT NULL DEFAULT 5`
   - `social_fund_pct REAL NOT NULL DEFAULT 5`
   - `education_fund_pct REAL NOT NULL DEFAULT 5`
   - *(Opsional disarankan)* `shu_distribution_basis TEXT NOT NULL DEFAULT 'ACCRUAL' CHECK (shu_distribution_basis IN ('ACCRUAL', 'REALIZED_CASH'))` agar preferensi basis SHU (`yearEndClosingService.ts:43,985`) juga persisten di D1.
2. **Tabel `fiscal_year_closings` (`migrations/0003_pos_cashflow_closing.sql:576-606`) kekurangan 12 kolom AD/ART Primkoppol** yang ditulis oleh `executeYearEndClosing` (`src/services/yearEndClosingService.ts:2192-2205`) dan dibaca oleh `mapClosingRecord` (`src/services/yearEndClosingService.ts:1022-1045`):
   - Persentase (`REAL NOT NULL DEFAULT 0`): `member_borrower_pct`, `member_depositor_pct`, `management_fund_pct`, `employee_fund_pct`, `social_fund_pct`, `education_fund_pct`
   - Nominal (`INTEGER NOT NULL DEFAULT 0`): `member_borrower_amount`, `member_depositor_amount`, `management_fund_amount`, `employee_fund_amount`, `social_fund_amount`, `education_fund_amount`
3. **Tabel `prior_year_adjustments` BELUM ADA SAMA SEKALI di `migrations/0001..0004`** (padahal aktif dipakai oleh `getPriorYearAdjustments` & `recordPriorYearAdjustment` di `src/services/yearEndClosingService.ts:2448-2765` dan modal Jurnal Penyesuaian Pasca-RAT di `src/pages/admin/TutupBuku.tsx`). Referensi skema asli ada di `supabase/migrations/038_create_prior_year_adjustments.sql:5-24` — untuk D1/SQLite gunakan tipe `TEXT` untuk UUID/tanggal, `INTEGER NOT NULL CHECK (amount > 0)` untuk `amount`, FK `member_id TEXT REFERENCES anggota(id) ON DELETE SET NULL`, `created_by TEXT REFERENCES users(id) ON DELETE SET NULL`, serta indeks `(closed_fiscal_year, created_at DESC)`.

---

## 2. Konvensi `functions/lib/*`, Middleware, & Pola Endpoint Wave 4

### 2.1 Middleware & Auth (`functions/api/_middleware.ts`, `functions/lib/auth.ts`, `functions/lib/types.ts`)
- Semua route `/api/*` (kecuali `/api/auth/{login,logout,setup}`) otomatis melewati `functions/api/_middleware.ts:19-100`, yang memverifikasi cookie `siskop_session` (HS256 JWT), memuat row `users` aktif + `user_restrictions`, dan mengisi `context.data.user` (`AuthUser`).
- Handler endpoint menggunakan tipe `AppPagesFunction` (`functions/lib/types.ts:49`), tetap mengecek `if (!data.user) return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);`, dan memanggil `const denied = requireAdmin(context); if (denied) return denied;` (`functions/lib/audit.ts:31-39`) untuk aksi mutasi admin.
- Response JSON selalu lewat `jsonResponse(data, status)` (`functions/lib/auth.ts:289-299`).

### 2.2 Shared D1 & Audit Helpers (`functions/lib/d1Helpers.ts`, `functions/lib/audit.ts`)
- `executeChunkedBatch(db, statements, chunkSize = 40)` (`functions/lib/d1Helpers.ts:6-25`): wajib dipakai untuk penulisan massal (mis. upsert `monthly_member_summaries`, `shu_member_distributions`, dan pengkreditan `deposit_transactions` SHU) agar aman dari batas parameter/statement D1.
- `getEffectivePeriodDateIso(periodYear, periodMonth)` (`functions/lib/d1Helpers.ts:31-43`): mengembalikan akhir bulan `YYYY-MM-DD` (mis. `(2026, 2) -> '2026-02-28'`).
- `getTodayJakartaIso()` (`functions/lib/d1Helpers.ts:48-68`): tanggal hari ini zona WIB (`Asia/Jakarta`) `YYYY-MM-DD` — penting untuk metrik "Penjualan Hari Ini" di Dashboard.
- `toIntRupiah(value, fallback = 0)` (`functions/lib/d1Helpers.ts:73-88`): koersi integer Rupiah eksak.
- `parseJsonBody(request)` (`functions/lib/d1Helpers.ts:100-110`): parser body JSON aman.
- `writeAuditLog(db, params)` (`functions/lib/audit.ts:59-113`): menghormati flag `cooperative_settings.audit_logging_enabled`. **Catatan khusus:** `saveMonthlyClosing` secara eksplisit **TIDAK menulis ke `audit_logs`** (`monthlyClosingService.ts:2719`), sedangkan `executeYearEndClosing` menulis penanda `OPENING_BALANCE_NEW_YEAR` dan `recordPriorYearAdjustment` menulis `PRIOR_YEAR_ADJUSTMENT` (`yearEndClosingService.ts:2355-2381,2732-2759`).

### 2.3 Pola Endpoint Wave 4 (`functions/api/cash-flow/index.ts`) & Frontend Client (`src/lib/apiClient.ts`)
- Endpoint Wave 4 (`functions/api/cash-flow/index.ts:182-796`) memisahkan GET (read + server-side summary) dan POST (multi-action via `body.action` atau sub-route khusus), melakukan kalkulasi `openingBalance` (`SALDO_AWAL_*` + `priorOperationalNet`), dan mengembalikan payload JSON terstruktur.
- Frontend memanggil endpoint via `apiFetch<T>(url, options)` (`src/lib/apiClient.ts:13-65`) yang otomatis mengirim `credentials: 'include'`, set header `Content-Type: application/json`, dan melempar `ApiError(status, message, data)` saat `!response.ok`.

---

## 3. Pemetaan Detail Modul Wave 5 (Query, Logika Bisnis, & Kontrak Frontend)

### 3.1 Dashboard Admin & Dashboard Simpanan
1. **`src/services/dashboardService.ts:14-112`** (`getDashboardStats` / `fetchDashboardMetrics`):
   - Query `sales` hari ini (`SUM(total_amount)` — gunakan `getTodayJakartaIso()` pada `transaction_date` atau `created_at` WIB, status `completed`), `loans` aktif JOIN `anggota` berstatus `aktif` (`COUNT`), dan `products` aktif dengan `stock <= 5` (`COUNT`).
   - Return: `{ totalPenjualanHariIni, totalPinjamanAktif, stokKritis, transaksiTersimpan: 0 }`.
2. **`src/pages/admin/AdminDashboard.tsx:79-310`**:
   - Selain memanggil `getDashboardStats()`, `getCommitmentStats()` (`koperasiService.ts`), `getPaidOffLoansReport()` (`paidOffLoansReportService.ts`), dan `generateDatabaseBackup()` (`backupService.ts`), halaman ini memiliki **2 query Supabase langsung**:
     - `fetchTotalActiveLoanReceivable()` (`AdminDashboard.tsx:79-179`): hitung total sisa piutang pinjaman aktif milik anggota `aktif` dari `loans` (`berjalan`, `active`, `approved`, `disbursed`) + `loan_schedules` (`MAX(principal_amount, SUM(target_amount)) - SUM(paid_amount)`, fallback `sisa_pinjaman`).
     - `fetchNetMemberSavings()` (`AdminDashboard.tsx:181-276`): hitung saldo bersih simpanan (`POKOK`, `WAJIB`, `BELANJA`, `LEBARAN`, `totalAll`) milik anggota `aktif` dari `deposit_transactions` (`deposit` minus `withdrawal`).
   - **Rekomendasi API:** `GET /api/dashboard/summary` dapat mengembalikan metrik `stats` + `totalActiveLoanReceivable` + `savingsBreakdown` (dan opsional `paidOffLoansCount` / `commitmentStats`) dalam 1 endpoint terpadu.
3. **`src/pages/admin/DashboardSimpanan.tsx:1-120`**:
   - **Tidak mengimpor `supabaseClient` secara langsung**; seluruh data diambil lewat `getAggregateSavingsBills` & `paySavingsBillArrears` dari `src/services/savingsBillingService.ts` (yang masih menggunakan `supabaseClient`). Perlu dipastikan apakah migrasi `savingsBillingService.ts` masuk Wave 5 atau sudah punya endpoint `/api/deposits/*`.

### 3.2 Laporan Keuangan Terpadu (`src/pages/admin/laporan-keuangan/index.tsx` & `LaporanKeuangan.tsx`)
- `src/pages/admin/LaporanKeuangan.tsx:1-2` hanyalah re-export dari `./laporan-keuangan`.
- `src/pages/admin/laporan-keuangan/index.tsx:3295-3336` (`fetchData`) memanggil 7 fungsi paralel:
  1. **`getCashFlowReport(startDate, endDate, unit)` (`index.tsx:1761-2129`)**:
     - Saat ini memanggil 9 fungsi sync idempoten client-side (`syncStoreCreditPaymentsToCashFlow`, `syncOpeningSavingsBalanceToCashFlow`, dll.) — di arsitektur D1 semua transaksi operasional Wave 2–4 sudah atomik menulis `cash_flow` di backend, sehingga GET laporan cukup baca bersih dari D1 (dengan opsi tombol/aksi sync terpisah bila diperlukan).
     - **Logika `openingBalance` (`index.tsx:1267-1344, 1789-1809`)**:
       - Jika `startDate` adalah tanggal 1 suatu bulan, cek arsip `monthly_closings` untuk bulan `M-1` (`fetchApprovedMonthlyClosingForPriorMonth`). Bila ada → `prePeriodOpeningBalance = prev.closing_cash_balance`, `openingBalanceSource = 'monthly_closing'`, sertakan `openingBalanceArchive`.
       - Bila tidak ada → live scan `cash_flow` (`transaction_date < startDate`) + `sales` tunai (`paid_cash > 0`) yang belum tercatat di `cash_flow` (`computeOpeningBalanceFromRows`, `index.tsx:265-295`), `openingBalanceSource = 'live_scan'`.
     - **Logika baris `SALDO_AWAL_*` pada tanggal mulai (`index.tsx:1844-1885`)**:
       - Baris `cash_flow` berkategori `SALDO_AWAL*` yang jatuh tepat pada `startDate` ditandai `isOpeningRow: true`, `opening_amount`, `kas_masuk: 0`, `kas_keluar: 0`, dan nominalnya ditambahkan ke `openingBalance` (`prePeriodOpeningBalance + periodStartOpeningDelta`) sehingga tidak mendistorsi `inflowTotal`/`outflowTotal` periode.
     - **Top-Up consolidation `subRows` (`index.tsx:65-68, 3379-3395, 4948-5205`)**:
       - Menggunakan helper murni `consolidateTopupCashFlowTransactions` & `extractTopupRelationsFromLoans` (`src/utils/topupCashFlowGrouping.ts`) dan `deduplicateClearanceRowsInMemory` (`src/utils/clearanceCashFlowFormat.ts`). Membutuhkan relasi `loans.refinanced_loan_id` / `loan_number` agar baris pelunasan top-up dikelompokkan ke 1 parent row dengan `isTopupGroup: true` dan `subRows[]`.
  2. **`getShuEstimation(startDate, endDate)` (`index.tsx:2130-2920`)**:
     - Query `sales` (`sale_status = 'completed'`, berbasis `transaction_date`) + `sale_items` (`qty`, `price`, `buy_price`, `subtotal`) + `products` (`buy_price`, `category_id`) + `product_categories` → `grossSales`, `cogs`, `grossProfit`, `marginByCategory`, `shuReferenceRows`.
     - Query `loan_repayments` (filter redundant legacy top-up & non-kompensasi via `filterRedundantLegacyTopupRepayments` & `isTopupCompensationPaymentMethod`) + `loans` + `loan_schedules` → `goodsFinancingMargin`.
     - Query `cash_flow` (`direction = 'out'`, kategori beban operasional) → `opex`.
     - Query `stock_opname_adjustments` → `opnameImpact`.
  3. **`getOutstandingLoanReceivableSummary(endDate)` (`index.tsx:1455-1520`)**: query `loans` + `loan_repayments` as-of `endDate`.
  4. **`getMemberSavingsLiabilitySummary(endDate)` (`index.tsx:1612-1657`)**: query `deposit_transactions` + `member_deposits` as-of `endDate`.
  5. **`getInventoryAssetSummary()` (`index.tsx:1692-1709`)**: `SUM(stock * buy_price)` dari `products` aktif.
  6. **`getOutstandingStoreCreditSummary()`** (dari `storeCreditLedgerService.ts`, sudah ada endpoint `/api/store-credit`).
  7. **`getFiscalYearClosing(filteredFiscalYear)`** (dari `yearEndClosingService.ts`).

### 3.3 Tutup Bulan Berjenjang (`src/services/monthlyClosingService.ts` & `src/pages/admin/MonthlyClosing.tsx`)
- `MonthlyClosing.tsx:29-43` **tidak menggunakan `supabaseClient` langsung**; semua interaksi DB melewati `monthlyClosingService.ts` (+ `getKoperasiProfile` dari `settingsService.ts` yang sudah migrasi).
- **Fungsi & Logika Bisnis Kunci di `monthlyClosingService.ts`**:
  1. **`getMonthlyClosingsByYear(fiscalYear)` (`line 3033`)** & **`getMonthlyMemberSummaries(fiscalYear, periodMonth)` (`line 837`)**: membaca arsip `monthly_closings` dan `monthly_member_summaries` (join `anggota` untuk `satker` & `nomor_referensi`).
  2. **`calculateMonthlySnapshot(fiscalYear, periodMonth)` (`line 1050-2714`)**:
     - **Roll-Forward M-1 → M vs Bootstrap**: cek apakah arsip `monthly_closings` + `monthly_member_summaries` bulan sebelumnya (`M-1`, atau Des `Y-1` untuk Jan) tersedia. Jika ya (`mode: 'roll_forward'`), `openingCashBalance = prevClosing.closing_cash_balance`, dan saldo awal per anggota (`opening_pokok..lebaran`, `opening_loan`, `opening_store_credit`, `opening_failed_debit`) serta akumulasi YTD (`ytd_shopping`, `ytd_loan_margin`, bila tahun sama & `month > 1`) diambil langsung dari `closing_*` bulan M-1 (`lines 2099-2104, 2268-2358`). Jika tidak (`mode: 'bootstrap'`), hitung kumulatif dari seluruh transaksi sebelum `monthStartDate`.
     - **Filtering Anggota `RESIGNED` (`lines 1995-2078`)**:
       - Anggota aktif selalu masuk dengan `memberStatus: 'ACTIVE'`.
       - Anggota `RESIGNED` yang `clearanceDate > monthEndDate` masih dianggap `'ACTIVE'` pada bulan `M`.
       - Anggota `RESIGNED` hanya masuk dengan `memberStatus: 'RESIGNED'` & `needsResignationClearance: true` jika `clearedInMonth || prevTotalBalance > 0 || hasMonthActivity`; saldo akhir simpanan/pinjaman/bon toko/gagal debet-nya dinolkan (`closing* = 0`, residual dicatat ke `out*`/`paid*`) sehingga bulan `M+1` tidak lagi membawa saldo mati (`lines 2272-2278, 2303-2312, 2331-2340`).
     - **Neraca 2 Sisi (`computeMonthlyBalanceSheet`, `line 241`)**: Aktiva (`closingCashBalance + totalLoanReceivable + totalStoreCreditReceivable + totalFailedDebitReceivable + inventoryValuation`) = Passiva (`totalSavingsBalance + unpaidSupplierDebt + initialCapitalAndReserves + ytdNetShu`).
  3. **`saveMonthlyClosing(payload, options)` (`line 2721-3028`)**:
     - **Validasi berurutan (`lines 2727-2740`)**: jika `periodMonth > 1` dan sudah ada arsip bulan lebih awal, wajib bulan `M-1` sudah disahkan terlebih dahulu.
     - **Upsert `monthly_closings`** (`ON CONFLICT (fiscal_year, period_month)`) dengan `approved_by = data.user.id`.
     - **Upsert `monthly_member_summaries`** secara chunked (`executeChunkedBatch(..., 40)` di D1) + hapus baris `staleMemberIds` yang tidak lagi termasuk dalam snapshot bulan tersebut (`lines 2960-2989`).
     - **Cascade Refresh berantai (`lines 3003-3025`)**: setelah bulan `M` disimpan (bila `!options?.skipCascade`), cari seluruh arsip bulan `M+1..12` pada tahun yang sama yang sudah disahkan, hitung ulang snapshot-nya berurutan, dan simpan ulang sambil **mempertahankan notulensi rapat** (`minutes_number`, `meeting_date`, `attendees`, `evaluation_notes`) masing-masing bulan.
     - **Tanpa `audit_logs`** (`line 2719`).

### 3.4 Tutup Buku Akhir Tahun / RAT & SHU (`src/services/yearEndClosingService.ts` & `src/pages/admin/TutupBuku.tsx`)
- `TutupBuku.tsx:35,827` masih punya 1 import langsung `supabase` hanya untuk mengambil daftar dropdown `anggota` (`id, nrp, nama`) di modal Jurnal Penyesuaian Pasca-RAT — ganti dengan `GET /api/members` atau `memberService`.
- **Fungsi & Logika Bisnis Kunci di `yearEndClosingService.ts`**:
  1. **`getOrInitYearEndSettings(fiscalYear)` (`line 897`)** & **`saveYearEndSettings(settings)` (`line 937`)**: CRUD `rat_shu_settings` dengan validasi total persentase AD/ART (`validateRatSettings`, `line 333`).
  2. **`getFiscalYearClosing(fiscalYear)` (`line 1056`)** & **`getFiscalYearClosingsHistory()` (`line 1105`)**: baca `fiscal_year_closings`.
  3. **`getAnnualShuLiquidityBreakdown(fiscalYear)` (`line 740`)**: hitung piutang bon toko belum lunas & margin tertunda (`deferredStoreCreditMargin`) dari `sales`, `sale_items`, `products`, `store_credit_payments` untuk basis `REALIZED_CASH` vs `ACCRUAL`.
  4. **`computeYearEndPreview(fiscalYear, settings)` (`line 1304`)**: agregasi omzet, HPP, margin pembiayaan barang, OPEX, saldo kas/pinjaman/bon/simpanan akhir tahun, serta kontribusi simpanan & transaksi per anggota (memanfaatkan `monthly_closings` / `monthly_member_summaries` bila lengkap atau live scan), lalu distribusi SHU (`calculateShuAllocation` & `distributeMemberShuRows`).
  5. **`executeYearEndClosing(fiscalYear, settings, notes, options)` (`line 2093-2395`)**:
     - Idempoten (tolak bila `fiscal_year_closings` sudah `CLOSED`).
     - Simpan `rat_shu_settings`, hitung preview, terapkan opsional **`offsetUnpaidStoreCredit`** (potong SHU anggota untuk melunasi bon toko aktif via `store_credit_payments` / `store_credit_schedules`).
     - Insert `fiscal_year_closings` + chunked insert `shu_member_distributions`.
     - Jika `memberShuTotal > 0`:
       - `CASH_PAYOUT` → insert `cash_flow` (`direction='out'`, `category='PEMBAGIAN_SHU_RAT'`, `transaction_date='${fiscalYear}-12-31'`, `amount=netCashShuOut`).
       - `CREDIT_SAVINGS` → pastikan `member_deposits` ada untuk `target_deposit_type_code`, insert `deposit_transactions` (`transaction_type='deposit'`, `transaction_date='${fiscalYear}-12-31'`), dan update `member_deposits.balance`.
     - Insert audit marker `OPENING_BALANCE_NEW_YEAR` ke `audit_logs`.
  6. **`getPriorYearAdjustments(closedFiscalYear)` (`line 2448`)** & **`recordPriorYearAdjustment(params)` (`line 2507-2765`)**:
     - Validasi tahun buku sudah `CLOSED`.
     - Catat efektif per `${closedFiscalYear + 1}-01-01`:
       - `CASH_VAULT` → insert `cash_flow` (`category='KOREKSI_TAHUN_LALU'`, `transaction_date='${effectiveYear}-01-01'`).
       - `MEMBER_SAVINGS` → insert `deposit_transactions` (`payment_method='koreksi_pasca_rat'`, `for_year=effectiveYear`, `for_month=1`) + recompute `member_deposits.balance` + insert baris penyeimbang `cash_flow` (`KOREKSI_TAHUN_LALU`).
       - `RESERVE_EQUITY` → hanya catat di `prior_year_adjustments` (non-kas).
     - Insert log ke `prior_year_adjustments` + `audit_logs` (`PRIOR_YEAR_ADJUSTMENT`).

---

## 4. Inventaris Lengkap Import `supabaseClient` / `@supabase/supabase-js` yang Tersisa di `src/`

Hasil pemindaian rekursif `Get-ChildItem -Path src -Recurse -Include *.ts,*.tsx` menemukan **105 file** total: **52 file produksi** (termasuk `src/lib/supabaseClient.ts`) dan **53 file test (`*.test.ts(x)`)**.

### 4.1 File Produksi yang Masuk Scope Langsung Wave 5 (8 file)
1. `src/services/dashboardService.ts`
2. `src/pages/admin/AdminDashboard.tsx`
3. `src/pages/admin/laporan-keuangan/index.tsx`
4. `src/services/monthlyClosingService.ts`
5. `src/services/yearEndClosingService.ts`
6. `src/pages/admin/TutupBuku.tsx`
7. *(Pendukung Dashboard Admin)* `src/services/paidOffLoansReportService.ts` & `src/services/koperasiService.ts` (dipanggil langsung oleh `AdminDashboard.tsx:3-5`)
8. *(Pendukung Dashboard Simpanan)* `src/services/savingsBillingService.ts` (dipanggil langsung oleh `DashboardSimpanan.tsx:4-5`)

### 4.2 File Produksi Non-Wave-5 yang Masih Mengimpor `supabaseClient` (43 file + `src/lib/supabaseClient.ts`)
Perlu dicatat oleh planner untuk diputuskan apakah dibersihkan di fase/wave cutover berikutnya atau sebagian dirapikan di Wave 5 (jangan hapus `src/lib/supabaseClient.ts` sebelum semua 43 file ini dimigrasi!):

- **Pages (10 file):**
  - `src/pages/admin/ApprovalPinjaman.tsx`
  - `src/pages/admin/BukuBesarBelanja.tsx`
  - `src/pages/admin/ComplianceMatrix.tsx`
  - `src/pages/admin/InputReturPembelian.tsx`
  - `src/pages/admin/ManajemenReturPembelian.tsx`
  - `src/pages/admin/RekeningKoranSimpanan.tsx`
  - `src/pages/admin/StockOpnameAudit.tsx`
  - `src/pages/admin/penarikan-simpanan/BulkLebaranTab.tsx`
  - `src/pages/admin/penarikan-simpanan/index.tsx`
- **Components (7 file):**
  - `src/components/compliance/SavingsLedgerMatrixModal.tsx`
  - `src/components/loans/LoanDetailModal.tsx`
  - `src/components/members/MemberLedgerModal.tsx`
  - `src/components/members/MemberMigrationDetailModal.tsx`
  - `src/components/members/VoluntaryWithdrawalModal.tsx`
  - `src/components/pos/BayarBonModal.tsx`
  - `src/components/pos/StoreCreditScheduleModal.tsx`
- **Services (22 file):**
  - `src/services/backupService.ts` *(juga dipanggil tombol backup di `AdminDashboard.tsx:9`)*
  - `src/services/batchUpdateService.ts`
  - `src/services/bulkWithdrawalService.ts`
  - `src/services/cashFlowAuditService.ts`
  - `src/services/complianceService.ts`
  - `src/services/depositManagementService.ts`
  - `src/services/inventoryMutationService.ts`
  - `src/services/memberExcelService.ts`
  - `src/services/memberService.ts`
  - `src/services/posSettingsService.ts`
  - `src/services/purchaseReturnService.ts`
  - `src/services/savingsMatrixService.ts`
  - `src/services/savingsRateService.ts`
  - `src/services/savingsWithdrawalService.ts`
  - `src/services/setoranService.ts`
  - `src/services/shoppingSavingsLedgerService.ts`
  - `src/services/stockOpnameService.ts`
  - `src/services/systemResetService.ts`
  - `src/services/voluntarySavingsService.ts`
  - `src/services/withdrawalReportService.ts`
- **Utils & Lib (5 file):**
  - `src/lib/supabaseClient.ts`
  - `src/utils/initialLoansParser.ts`
  - `src/utils/initialSavingsParser.ts`
  - `src/utils/receiptGenerator.ts`
  - `src/utils/savingsMatrixExporter.ts`

### 4.3 File Test (`*.test.ts` / `*.test.tsx`) — 53 file
Seluruh 53 file test yang mengimpor/me-mock `supabaseClient` (termasuk `dashboardService.test.ts`, `laporan-keuangan/index.test.tsx`, `monthlyClosingService.test.ts`, `yearEndClosingService.test.ts`) perlu diperbarui mock-nya ke `apiFetch` / `fetch` seiring migrasi service masing-masing.

---

## 5. Unknowns / Catatan Risiko untuk Planner

1. **`backupService.ts` di `AdminDashboard.tsx:9`**: `AdminDashboard.tsx` memanggil `generateDatabaseBackup()` dari `src/services/backupService.ts` yang masih menggunakan `supabaseClient`. Planner perlu menentukan apakah tombol backup database juga dimigrasi ke endpoint D1 di Wave 5 atau ditunda ke Wave Cutover akhir.
2. **Batas CPU / subrequest Cloudflare Workers saat Cascade Refresh & Year-End Closing**: `saveMonthlyClosing` dapat memicu cascade refresh hingga 11 bulan (`M+1..12`), dan `executeYearEndClosing` dapat mengkredit ratusan anggota sekaligus. Semua write massal wajib menggunakan `executeChunkedBatch(env.DB, stmts, 40)` dan sebisa mungkin melakukan agregasi di SQL (bukan memuat seluruh histori mentah berulang-ulang per bulan).
3. **Konfigurasi Wrangler / D1 remote**: Belum diperiksa apakah migrasi `0005` perlu dijalankan lokal saja (`wrangler d1 migrations apply --local`) selama fase development atau juga remote.
