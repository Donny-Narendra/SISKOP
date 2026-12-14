# Phase 119 Research — Kliring Atomik 3 Mesin, `RESIGNED_DEBT`, SHU Tahun Berjalan, & Archive

> **Mode:** Research (Level 2)  
> **Scope:** Arsitektur 3 Mesin "1 Baris + JSON" — Fase 5 (`.gsd/THREE_ENGINE_ROADMAP.md:3,46-50,62`)  
> **Non-Negotiable Constraints:** Zero `audit_logs` writes/queries in new code (`.gsd/THREE_ENGINE_ROADMAP.md:11`), `--local` D1 migrations only (`.gsd/THREE_ENGINE_ROADMAP.md:12`), Rupiah `INTEGER` / boolean `INTEGER (0/1)` / ISO-8601 & JSON `TEXT` (`.gsd/THREE_ENGINE_ROADMAP.md:13`), terminology lock (`cancel pembayaran` vs `Gagal Debet (Dana Talangan)` — `.gsd/THREE_ENGINE_ROADMAP.md:14-16`), and GSD proof/shell rules (`PROJECT_RULES.md:23-38,191-206`).

---

## 1. Skema Database (`migrations/0001`..`0017`) & Kebutuhan Migrasi `0018_phase119_clearance_closing_shu.sql`

### 1.1 `anggota` (`migrations/0002_members_savings_loans.sql:12-49`)
- **Dua kolom status**:
  - `status TEXT NOT NULL DEFAULT 'aktif' CHECK (status IN ('aktif', 'nonaktif'))` (`0002:19`)
  - `membership_status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (membership_status IN ('ACTIVE', 'SUSPENDED', 'PENDING_RESIGNED', 'READY_TO_RESIGN', 'RESIGNED', 'BLOCKED'))` (`0002:20-29`)
- **Belum menerima `'RESIGNED_DEBT'`** pada CHECK constraint `anggota.membership_status` (tercatat secara eksplisit di `migrations/0017_three_engine_schema_expand.sql:10-17` dan `.gsd/THREE_ENGINE_ROADMAP.md:49`).
- **Indeks eksisting pada `anggota`** (setelah `0010_d1_index_balance_audit.sql:12` menghapus `idx_anggota_nrp` yang duplikat dari `UNIQUE`):
  - `idx_anggota_nomor_referensi ON anggota (nomor_referensi)` (`0002:46`)
  - `idx_anggota_satker ON anggota (satker)` (`0002:47`)
  - `idx_anggota_membership_status ON anggota (membership_status)` (`0002:48`)
  - `idx_anggota_nama ON anggota (nama)` (`0002:49`)
- **Daftar lengkap 15 tabel yang memiliki FK `REFERENCES anggota(id)`** (wajib `PRAGMA foreign_keys = OFF;` saat table-rebuild `anggota`, lalu `PRAGMA foreign_keys = ON;`):
  1. `member_lebaran_rates(member_id)` (`0002:86`)
  2. `member_deposits(member_id)` (`0002:103`)
  3. `loans(member_id)` (`0002:162`)
  4. `sales(member_id)` (`0003:237`)
  5. `parked_notes(member_id)` (`0003:281`)
  6. `store_credit_installment_plans(member_id)` (`0003:298`)
  7. `store_credit_schedules(member_id)` (`0003:317`)
  8. `store_credit_payments(member_id)` (`0003:342`)
  9. `failed_debits(member_id)` (`0003:379`)
  10. `failed_debit_transactions(member_id)` (`0003:402`)
  11. `member_clearance_logs(anggota_id)` (`0003:423`)
  12. `monthly_member_summaries(member_id)` (`0003:495`)
  13. `shu_member_distributions(member_id)` (`0003:614`)
  14. `prior_year_adjustments(member_id)` (`0005:52`)
  15. `lebaran_disbursement_items(member_id)` (`0006:45`)
  16. `flexible_credits(member_id)` (`0017:77`)
  17. `member_settlements(member_id)` (`0017:111`)
  *(Total 17 tabel referensi FK ke `anggota(id)`.)*

### 1.2 `member_settlements` (`migrations/0017_three_engine_schema_expand.sql:109-131`)
- Sudah ada di `0017`:
  - `id`, `member_id` (FK `anggota`), `settlement_date`, `settlement_type`, `total_savings`, `total_loans`, `total_flexible_credits`, `net_amount`, `residual_credit_id` (FK `flexible_credits`), `shu_eligible_year`, `shu_status DEFAULT 'PENDING_RAT'`, `shu_basis_savings_json DEFAULT '{}'`, `shu_basis_usaha_json DEFAULT '{}'`, `payment_method`, `notes`, `processed_by`, `created_at`, `updated_at`.
  - Indeks: `idx_member_settlements_member_year ON member_settlements (member_id, shu_eligible_year)` (`0017:130-131`).
- Catatan: Kolom `settlement_type` dan `shu_status` tidak memiliki CHECK constraint ketat sehingga siap menerima `'SURPLUS_PAYOUT'`, `'INSTANT_PAYOFF'`, `'RESIGNED_DEBT'` / `'TRANSFERRED_TO_DEBTOR'`, serta `'PENDING_RAT'`, `'DISTRIBUTED'`, `'COMPENSATED_TO_DEBT'`. Opsional: tambah kolom `shu_distributed_amount INTEGER NOT NULL DEFAULT 0` / `shu_compensated_amount INTEGER NOT NULL DEFAULT 0` / `shu_closing_id TEXT` jika ingin audit lengkap di `member_settlements`, atau simpan di `shu_member_distributions`.

### 1.3 `monthly_closings` & `monthly_member_summaries` (`migrations/0003_pos_cashflow_closing.sql:441-561`)
- `monthly_closings` (`0003:441-486`):
  - Memiliki `total_loan_receivable`, `total_store_credit_receivable`, `total_failed_debit_receivable` (`0003:456-458`). `BAYAR_SENDIRI` dan `SISA_KLIRING` saat ini diagregasikan ke `total_loan_receivable` (`functions/api/monthly-closing/preview.ts:1705-1745`).
  - Indeks duplikat `idx_monthly_closings_year_month` sudah dihapus di `0013_d1_index_audit_tuning.sql:72`.
- `monthly_member_summaries` (`0003:490-561`):
  - **CHECK constraint lama**: `member_status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (member_status IN ('ACTIVE', 'RESIGNED'))` (`0003:498`).
  - **Belum menerima `'RESIGNED_DEBT'`**! Jika `monthly-closing/save.ts` menyimpan anggota `RESIGNED_DEBT`, SQLite akan melempar `CHECK constraint failed`.
  - Indeks eksisting (setelah `0013:76-77` menghapus `idx_mms_year_month` & `idx_mms_year_month_status`):
    - `UNIQUE (fiscal_year, period_month, member_id)` (`0003:555`)
    - `idx_mms_member_year_month ON monthly_member_summaries (member_id, fiscal_year, period_month)` (`0003:559`)
    - `idx_mms_closing_id ON monthly_member_summaries (monthly_closing_id)` (`0003:560`)

### 1.4 `fiscal_monthly_summaries` (`migrations/0012_fiscal_monthly_summaries.sql:7-27`)
- Composite PK `(fiscal_year, period_month)`, zero secondary indexes, dirty flag `needs_recalc INTEGER NOT NULL DEFAULT 1`.
- Tidak memiliki CHECK constraint status anggota; tidak perlu rebuild.

### 1.5 Tabel Year-End / SHU (`migrations/0003:563-626`, `migrations/0005:9-63`)
- `rat_shu_settings` (`0003:563-574` + 7 kolom AD/ART di `0005:9-17`).
- `fiscal_year_closings` (`0003:576-608` + 13 kolom AD/ART di `0005:22-37`).
- `shu_member_distributions` (`0003:610-626`; `idx_shu_member_dist_closing` dihapus di `0013:83`, tersisa `UNIQUE (closing_id, member_id)` dan `idx_shu_member_dist_year`).
- `prior_year_adjustments` (`0005:42-63`).
- Tidak ada CHECK constraint status anggota pada tabel SHU; tidak perlu rebuild.

### 1.6 Kesimpulan Kebutuhan Migrasi `0018_phase119_clearance_closing_shu.sql`
**YA, WAJIB.** `0018_phase119_clearance_closing_shu.sql` diperlukan untuk:
1. **Table-rebuild `anggota`** (dengan `PRAGMA foreign_keys = OFF; ... PRAGMA foreign_keys = ON;`) untuk memperluas CHECK `membership_status` agar menerima `'RESIGNED_DEBT'` dan mempertahankan seluruh 4 indeks non-redundant (`idx_anggota_nomor_referensi`, `idx_anggota_satker`, `idx_anggota_membership_status`, `idx_anggota_nama`).
2. **Table-rebuild `monthly_member_summaries`** (dengan `PRAGMA foreign_keys = OFF; ... PRAGMA foreign_keys = ON;`) untuk memperluas CHECK `member_status IN ('ACTIVE', 'RESIGNED', 'RESIGNED_DEBT')` dan mempertahankan 2 indeks non-redundant (`idx_mms_member_year_month`, `idx_mms_closing_id`).
3. **Opsional (aditif)**: bila perlu kolom tracking `sisa_kliring` eksplisit di `monthly_member_summaries` (atau tetap menampung `SISA_KLIRING` di `closing_loan` sesuai pola `preview.ts:1717-1745` + menambah kolom `closing_sisa_kliring` bila diperlukan UI Tabel 3B), serta kolom tracking distribusi SHU di `member_settlements` (`shu_closing_id`, `shu_distributed_amount`, `shu_compensated_amount`).

---

## 2. Implementasi Saat Ini: `/api/settlements/*`, Flexible Credits Installments, D1 Engine Libs, & Shared Engines

### 2.1 `/api/settlements/*` (Masih Legacy!)
- `functions/api/settlements/index.ts` (96 baris): `GET` masih membaca `member_clearance_logs` (`index.ts:62`), bukan `member_settlements`.
- `functions/api/settlements/preview.ts` (190 baris): `GET` masih menghitung saldo simpanan dari `deposit_transactions` (`preview.ts:80-87,114-139`), menghitung pinjaman dari `loan_repayments` (`preview.ts:89-107,154-172`), dan **sama sekali belum membaca `flexible_credits` (Mesin 3)** maupun preview hak SHU tahun berjalan.
- `functions/api/settlements/process.ts` (628 baris): `POST` masih legacy:
  - Mode `debtor_transition` (`process.ts:322-402`) hanya mengubah `anggota.membership_status = 'PENDING_RESIGNED'` tanpa menolkan simpanan, tanpa melunasi pinjaman/piutang lama, tanpa membuat `SISA_KLIRING` di `flexible_credits`, dan tanpa membekukan hak SHU.
  - Mode `instant_payoff` (`process.ts:407-627`) masih menulis `loan_repayments` (`process.ts:470`), mengupdate `loan_schedules` (`process.ts:496`), mengeset `loans.status = 'completed'` (`process.ts:508`), **tidak menolkan `member_deposits`**, **tidak menutup `flexible_credits`**, menulis `member_clearance_logs` (`process.ts:519`) alih-alih `member_settlements`, dan masih memanggil `writeAuditLog` (`process.ts:370,591`) yang melanggar aturan Zero `audit_logs`.

### 2.2 `functions/api/flexible-credits/installments.ts` & `[id]/installments.ts`
- `functions/api/flexible-credits/[id]/installments.ts` (23 baris): wrapper tipis yang meneruskan `POST` & `DELETE` ke `handleFlexibleCreditInstallmentPost` dan `handleFlexibleCreditInstallmentCancel` di `../installments`.
- `functions/api/flexible-credits/installments.ts` (1125 baris):
  - Sudah mendukung `credit_type = 'SISA_KLIRING'` untuk label (`installments.ts:130-131`) dan prefix ref `ANG-SK` (`installments.ts:140`).
  - **Gap Fase 5**: Baik pada single installment (`installments.ts:1009-1062`), batch installments (`installments.ts:435-860`), maupun cancel installment (`installments.ts:241-430`), **belum ada logika auto-upgrade `anggota.membership_status` dari `'RESIGNED_DEBT'` → `'RESIGNED'`** saat `SISA_KLIRING` mencapai `status = 'PAID'` (`remaining_balance = 0`), maupun auto-revert `'RESIGNED'` → `'RESIGNED_DEBT'` saat angsuran `SISA_KLIRING` dibatalkan dan siklus terbuka kembali ke `'ACTIVE'`, beserta `bumpSyncVersionStmt(db, 'anggota')`.

### 2.3 D1 Engine Libs (`functions/lib/*EngineD1.ts`) & Pure Engines (`src/shared/engines/*.ts`)
- **Casing status eksak di D1 vs Pure Engine**:
  1. **Mesin 1 (`loans.status`)**: D1 memakai **lowercase** `'active'` | `'paid'` via `toLoanD1Status()` (`functions/lib/loanEngineD1.ts:173-175`); pure engine `LoanEngineState.status` memakai `'ACTIVE' | 'PAID'` (`src/shared/engines/loanScheduleEngine.ts:707`).
  2. **Mesin 2 (`member_deposits.status`)**: D1 & pure engine sama-sama memakai **UPPERCASE** `'ACTIVE'` | `'CLOSED'` (`functions/lib/depositEngineD1.ts:163`, `migrations/0017:65`).
  3. **Mesin 3 (`flexible_credits.status`)**: D1 & pure engine sama-sama memakai **UPPERCASE** `'ACTIVE'` | `'PAID'` (`migrations/0017:89`, `functions/lib/flexibleCreditEngineD1.ts:315,370`, `src/shared/engines/flexibleCreditEngine.ts:231`).
- **Mesin 1 (`loanScheduleEngine.ts` & `loanEngineD1.ts`)**:
  - `applyTopUpOrClearanceSettlement()` (`src/shared/engines/loanScheduleEngine.ts:467-516`) **sudah siap** mendukung `kind: 'KOMPENSASI_KLIRING'`, menutup seluruh termin tersisa dalam 1 entri rentang di `payment_history_json` dan mengeset `status = 'PAID'`, `closed_at`, `closed_reason`.
  - `pruneArchivedLoanMonthlySummary()` (`src/shared/engines/loanScheduleEngine.ts:523-541`) & `pruneArchivedLoanMonthlySummaryInD1()` (`functions/lib/loanEngineD1.ts:696-765`) sudah siap untuk memangkas `monthly_summary_json` pada akad `paid` di tahun yang tidak lagi punya akad `active` (menjaga `yearly_summary_json` utuh).
- **Mesin 2 (`depositSummaryEngine.ts` & `depositEngineD1.ts`)**:
  - `applyDepositWithdrawal()` (`src/shared/engines/depositSummaryEngine.ts:564-620`) secara ketat menolak `TIDAK_DITARIK` (`POKOK`, `WAJIB`) dan `KHUSUS_BELANJA_POS` (`BELANJA`).
  - **Gap Fase 5**: Belum ada helper pure khusus kliring (mis. `applyDepositClearanceCloseout()`) di `depositSummaryEngine.ts` yang menolkan 100% saldo semua jenis simpanan (termasuk `POKOK`, `WAJIB`, `BELANJA`, `LEBARAN`), mencatat `out` pada `monthly_summary[periodKey]`, me-rebuild `yearly_summary`, dan mengeset `status = 'CLOSED'`.
- **Mesin 3 (`flexibleCreditEngine.ts` & `flexibleCreditEngineD1.ts`)**:
  - `addFlexibleCreditAmount()` (`src/shared/engines/flexibleCreditEngine.ts:821-829`) sudah **menolak keras** penambahan utang baru pada `SISA_KLIRING`.
  - `createFlexibleCreditCycle()` (`flexibleCreditEngine.ts:776`) & `buildInsertFlexibleCreditStmt()` (`flexibleCreditEngineD1.ts:305-353`) siap dipakai untuk membuat 1 baris `SISA_KLIRING` saat kliring defisit.
  - `applyFlexibleCreditInstallment()` (`flexibleCreditEngine.ts:884-929`) siap dipakai untuk pelunasan kompensasi kliring atas siklus aktif `BON_TOKO` / `DANA_TALANGAN` / `BAYAR_SENDIRI` dengan `method: 'KOMPENSASI_KLIRING'` (tanpa menulis `cash_flow` unit) maupun kompensasi SHU RAT atas `SISA_KLIRING`.

---

## 3. Endpoint Transaksi Anggota Aktif & Pemeriksaan Status Anggota

| Endpoint / File | Cek Status Anggota Saat Ini | Gap untuk `RESIGNED_DEBT` / `RESIGNED` |
|---|---|---|
| `functions/api/deposits/batch.ts` | Hanya query `SELECT id, nrp, nama, satker FROM anggota` (`batch.ts:227`) & cek keberadaan anggota (`batch.ts:598`). **Tidak cek `membership_status`.** | Wajib tolak `membership_status !== 'ACTIVE'` (400/403) pada setoran batch/satuan. |
| `functions/api/deposits/lebaran-payout.ts` + `lebaran-cycles.ts` | Memanggil `fetchEligibleLebaranEngineAccounts()` (`lebaran-payout.ts:233`), yang memfilter `LOWER(COALESCE(a.status, '')) = 'aktif'` DAN `UPPER(TRIM(a.membership_status)) = 'ACTIVE'` (`lebaran-cycles.ts:574-575`). | **Sudah aman** — `RESIGNED_DEBT` & `RESIGNED` otomatis keluar dari pencairan Lebaran. |
| `functions/api/loans/index.ts` | `POST` mengambil `membership_status` (`loans/index.ts:621`) namun **tidak menolak** anggota non-`ACTIVE`. | Wajib tolak pengajuan/pencairan pinjaman baru jika `membership_status !== 'ACTIVE'`. |
| `functions/api/loans/repayments.ts` *(Catatan: tidak ada file `loans/batch.ts`; batch angsuran ada di sini)* | Batch filter mengecek `(legacySt === 'aktif' \|\| legacySt === 'active') && memSt === 'ACTIVE'` (`repayments.ts:852-858`). Masih ada kode legacy `PENDING_RESIGNED -> READY_TO_RESIGN` (`repayments.ts:412-413,472-473`). | Hapus/ganti transisi legacy `PENDING_RESIGNED -> READY_TO_RESIGN` (atau pastikan aman jika masih ada data transisi). |
| `functions/api/flexible-credits/index.ts` | `POST` menolak `credit_type === 'SISA_KLIRING'` (`index.ts:255-263`), tetapi query anggota (`index.ts:316`) **tidak mengambil atau memvalidasi `membership_status`**. | Wajib tolak penambahan `BON_TOKO` / `DANA_TALANGAN` / `BAYAR_SENDIRI` bila `membership_status !== 'ACTIVE'`. |
| `functions/api/pos/checkout.ts` | Mengambil `status, membership_status` (`checkout.ts:330`), cek `hydrated.status !== 'ACTIVE'` pada rekening belanja (`checkout.ts:398`) & `member.status === 'aktif'` (`checkout.ts:590`). **Tidak menolak `RESIGNED_DEBT` / `RESIGNED` pada `paidCredit` (Bon Toko) atau `paidDeposit`.** | Wajib tolak `paidDeposit > 0` atau `paidCredit > 0` bila `membership_status !== 'ACTIVE'`. |
| `functions/api/audit-orphan/scan.ts` | Membaca `SELECT id, nrp, nama, status FROM anggota` (`scan.ts:1529`). Memvalidasi `KLIRING_ANGGOTA_KELUAR` terhadap `anggota / deposit_transactions` (`scan.ts:699-710`), belum mengenali `member_settlements`. | Perlu mengenali `member_settlements` sebagai referensi sah `KLIRING_ANGGOTA_KELUAR` dan tidak menandai akun `RESIGNED_DEBT` (saldo simpanan 0, punya `SISA_KLIRING` aktif) sebagai anomali. |
| `functions/lib/dashboardMetrics.ts` | `active_members` & `member_deposits` memfilter `status = 'aktif' AND membership_status = 'ACTIVE'` (`dashboardMetrics.ts:164-165,244-245`). `loans` memfilter `a.status = 'aktif'` (`dashboardMetrics.ts:198`). **Tidak membaca `flexible_credits` sama sekali.** | Perlu memastikan metrik piutang (bila mencakup piutang bergulir/`SISA_KLIRING`) konsisten, dan anggota `RESIGNED_DEBT` (`status = 'nonaktif'`) tidak ikut dihitung sebagai `active_members`. |

---

## 4. Reporting, Tutup Bulan, & Tutup Buku RAT (`fiscalMonthlySummary`, `reports/financial`, `monthly-closing/*`, `year-end/*`)

### 4.1 `functions/lib/fiscalMonthlySummary.ts` & `functions/api/reports/financial.ts`
- **Sudah mengintegrasikan Mesin 3 (`flexible_credits`)** termasuk `SISA_KLIRING` (`fiscalMonthlySummary.ts:158,1451,1667`; `financial.ts:570,1035-1037`).
- **Masih memiliki fallback/query tabel legacy**:
  - `loan_repayments` + `loan_schedules` (`fiscalMonthlySummary.ts:1355-1356`; `financial.ts:409-410`)
  - `deposit_transactions` (`fiscalMonthlySummary.ts:1400`; `financial.ts:490`)
  - `store_credit_payments` (`fiscalMonthlySummary.ts:1419`; `financial.ts:522`)
  - `failed_debits` & `failed_debit_transactions` (`financial.ts:546-555,1236-1239`)
- **Implikasi Archive Fase 5**: Karena tabel legacy tetap dipertahankan sebagai arsip baca-saja untuk laporan historis pra-cutover (pola *Expand → Backfill → Switch → Archive*), laporan keuangan historis masih mengandalkan fallback tabel legacy tersebut — jangan `DROP TABLE` tabel legacy di Fase 5.

### 4.2 `functions/api/monthly-closing/*` (`index.ts`, `preview.ts`, `save.ts`)
- **Hanya mengenal 2 status anggota**:
  - `monthly-closing/preview.ts:9`: `export type MonthlyMemberSummaryStatus = 'ACTIVE' | 'RESIGNED';`
  - `monthly-closing/index.ts:67`: `String(row.member_status || '').toUpperCase() === 'RESIGNED' ? 'RESIGNED' : 'ACTIVE'` — akan menimpa `'RESIGNED_DEBT'` menjadi `'ACTIVE'`!
- **Masih membaca `member_clearance_logs` (bukan `member_settlements`)**: `monthly-closing/preview.ts:750`.
- **Bug kritis untuk `RESIGNED_DEBT` di Tabel 3B (`preview.ts:1466-1511,1705-1755`)**:
  - `SISA_KLIRING` sudah dimasukkan ke `closingLoan` (`preview.ts:1717-1745`).
  - Namun untuk anggota yang dianggap resign, `spec.needsResignationClearance = true` (`preview.ts:1508`) **memaksa `closingLoan = 0`** (`preview.ts:1751-1755`)!
  - Untuk `RESIGNED_DEBT`, simpanan (`closingPokok..closingLebaran`) memang harus Rp 0 dan pinjaman/bon/talangan lama Rp 0, **tetapi saldo `SISA_KLIRING` wajib tetap tampil (`closingLoan > 0`) dan `memberStatus = 'RESIGNED_DEBT'`** di Tabel 3B setiap bulan sampai `SISA_KLIRING` lunas Rp 0 (saat mana status naik menjadi `'RESIGNED'`).
- **Masih membaca `deposit_transactions` (`preview.ts:769,1561-1577`) & `loan_repayments` (`preview.ts:818,1628-1650`)**: Saat kliring atomik Fase 5 menolkan `member_deposits` dan melunasi `loans` hanya via Engine 1 & Engine 2 JSON (tanpa menulis `deposit_transactions` / `loan_repayments`), `monthly-closing/preview.ts` wajib membaca mutasi dari `member_deposits.monthly_summary_json` & `loans.payment_history_json`/`monthly_summary_json` (atau menggunakan `member_settlements` untuk clearance) agar tidak selisih Rp!

### 4.3 `functions/api/year-end/*` (`index.ts`, `preview.ts`, `close.ts`)
- `preview.ts` (83 baris) & `close.ts` adalah wrapper yang memanggil `computeYearEndPreviewD1` & `executeYearEndClosingD1` dari `year-end/index.ts`.
- **Gap SHU Tahun Berjalan bagi Anggota Resign/Pensiun (`year-end/index.ts`)**:
  1. **Eligibility & Basis Modal/Usaha (`year-end/index.ts:1283-1310,1367-1430`)**: Saat ini hanya menghitung `activeMembers` (`status === 'aktif' && membership_status === 'ACTIVE'`). Belum menggabungkan baris `member_settlements` dengan `shu_eligible_year = fiscalYear AND shu_status = 'PENDING_RAT'` (menggunakan `shu_basis_savings_json` dan `shu_basis_usaha_json` yang dibekukan saat kliring).
  2. **Kompensasi `SISA_KLIRING` pada RAT (`year-end/index.ts:1872-1928`)**: Saat ini hanya mengompensasi `BON_TOKO` di `flexible_credits`. Belum mengompensasi SHU anggota `RESIGNED_DEBT` ke siklus aktif `SISA_KLIRING` (dan jika setelah kompensasi `remaining_balance === 0`, otomatis menaikkan `anggota.membership_status` dari `'RESIGNED_DEBT'` → `'RESIGNED'` + bump `sync_versions('anggota')`).
  3. **Update status `member_settlements`**: Setelah `close` berhasil, wajib mengupdate `member_settlements.shu_status = 'DISTRIBUTED'` (atau `'COMPENSATED_TO_DEBT'` bila seluruhnya dipotong `SISA_KLIRING`).
  4. **Payout `CREDIT_SAVINGS` (`year-end/index.ts:2007,2351`)**: Masih menulis ke tabel legacy `deposit_transactions`. Anggota `RESIGNED` / `RESIGNED_DEBT` tidak memiliki rekening simpanan aktif (sudah `CLOSED`), sehingga sisa SHU bersih mereka setelah kompensasi utang wajib dibayarkan secara tunai (`CASH_PAYOUT`), bukan dikreditkan ke rekening simpanan yang sudah ditutup.

---

## 5. Frontend: File Paths, Services, Exporters, & Member Selectors

### 5.1 Kliring Anggota Keluar
- **Route aktual**: `/admin/clearance` (`src/App.tsx:234`) *(Catatan: bukan `/admin/kliring` di `App.tsx`, melainkan `/admin/clearance`!)*.
- **Halaman**: `src/pages/admin/SettlementClearance.tsx` (masih menggunakan `PENDING_RESIGNED` & `processDebtorTransition` di baris `33,102-103,140,337-338`).
- **Komponen**:
  - `src/components/settlement/ClearanceActionModal.tsx` (masih mencantumkan `PENDING_RESIGNED` di baris `192`).
  - `src/components/settlement/ClearancePrintTemplate.tsx`.
- **Service**: `src/services/settlementService.ts` (memanggil `/api/settlements/preview`, `/api/settlements/process`, `/api/settlements`).

### 5.2 Tutup Bulan (`/admin/tutup-bulan`)
- **Halaman**: `src/pages/admin/MonthlyClosing.tsx` (`src/App.tsx:315-318`) — `MemberBreakdownStatusFilter = 'ALL' | 'ACTIVE' | 'RESIGNED'` (`MonthlyClosing.tsx:57`), filter & badge Tabel 3A & 3B hanya memeriksa `row.memberStatus === 'RESIGNED'` (`MonthlyClosing.tsx:1450,1542,1773`).
- **Service**: `src/services/monthlyClosingService.ts` — `MonthlyMemberSummaryStatus = 'ACTIVE' | 'RESIGNED'` (`monthlyClosingService.ts:3`), `normalizeMemberSummaryStatus()` hanya mengembalikan `'RESIGNED' | 'ACTIVE'` (`monthlyClosingService.ts:397`).
- **Exporters**:
  - PDF: `src/utils/monthlyClosingPdfExporter.ts` (hanya cek `=== 'RESIGNED'` di baris `488,769,899`; Lampiran 3B di baris `856-905`).
  - Excel: `src/utils/monthlyClosingExcelExporter.ts` (hanya cek `=== 'RESIGNED'` di baris `643-644,756-757`).

### 5.3 Laporan Keuangan (`/admin/laporan-keuangan`)
- **Halaman**: `src/pages/admin/laporan-keuangan/index.tsx` (`src/App.tsx:30,297-300`). *(Catatan: ada juga file `src/pages/admin/LaporanKeuangan.tsx`, namun yang di-import `App.tsx` adalah `./pages/admin/laporan-keuangan`.)*
- **Exporters**:
  - Excel: `src/utils/financialReportExcelExporter.ts` (dipanggil di `laporan-keuangan/index.tsx:38,2255`).
  - PDF: `src/utils/financialReportPdfExporter.ts` (dipanggil di `laporan-keuangan/index.tsx:41,2327`).
- **Komponen terkait**: `src/components/finance/ShuReferenceDetailModal.tsx`.

### 5.4 Tutup Buku Akhir Tahun / RAT (`/admin/tutup-buku`)
- **Halaman**: `src/pages/admin/TutupBuku.tsx` (`src/App.tsx:37,324-328`).
- **Service**: `src/services/yearEndClosingService.ts`.
- **Exporters**:
  - PDF Berita Acara RAT: `src/utils/yearEndClosingPdfExporter.ts` (dipanggil di `TutupBuku.tsx:66,672`) & `src/utils/yearEndClosingPdf.ts`.
  - Excel/PDF Distribusi SHU: `src/utils/shuDistributionExporter.ts` (dipanggil di `TutupBuku.tsx:82`).

### 5.5 Member Selectors pada 4 Loket Transaksi & Master Anggota
- **Shared type**: `src/services/memberService.ts:48,103` belum menyertakan `'RESIGNED_DEBT'` pada union `membership_status`.
- **Manajemen Anggota**: `src/pages/admin/ManajemenAnggota.tsx:640,1534` perlu label & badge untuk `'RESIGNED_DEBT'` (mis. "Keluar (Ada Sisa Utang)").
- **4 Loket Transaksi**:
  1. **Loket Simpanan**: `src/pages/admin/TerimaSetoran.tsx`, `src/pages/admin/ComplianceMatrix.tsx` (hanya cek `SUSPENDED` di `601,1523,1575`), `src/pages/admin/penarikan-simpanan/BulkLebaranTab.tsx` (sudah difilter backend).
  2. **Loket Pinjaman**: `src/pages/admin/PengajuanPinjaman.tsx` menggunakan `src/components/common/MemberSelectAutosuggest.tsx` (`PengajuanPinjaman.tsx:47,1723`) + `getActiveMembersForLoan()` (`memberService.ts:677-687`, sudah filter `ACTIVE`); `src/pages/admin/LoanMatrix.tsx` (cek `SUSPENDED` di `121,1997`).
  3. **Loket Piutang Bergulir**:
     - `src/pages/admin/GagalDebet.tsx` menggunakan `src/components/common/MemberSearchAutocomplete.tsx` (`GagalDebet.tsx:29,1120`).
     - `src/pages/admin/BukuBesarBonToko.tsx` memanggil raw `GET /api/members` (`BukuBesarBonToko.tsx:285`) — perlu memastikan penambahan utang baru hanya mengizinkan anggota `ACTIVE`, sementara pembayaran angsuran `SISA_KLIRING` tetap dapat melihat anggota `RESIGNED_DEBT`.
  4. **Loket POS / Kasir**: `src/pages/pos/index.tsx` & `src/components/pos/SummaryPanel.tsx:98` menggunakan `src/components/pos/PosMemberSearch.tsx` (`filterPosMembers` tidak menyaring `membership_status` di dalam komponen; bergantung pada daftar `members` yang dipasok parent).

---

## 6. Unknowns / Hal yang Perlu Diputuskan di Tahap Planning

1. **Penanganan data eksisting `PENDING_RESIGNED` / `READY_TO_RESIGN` di DB lokal**: Belum diaudit apakah ada baris `anggota` di DB lokal dengan status `PENDING_RESIGNED` atau `READY_TO_RESIGN` yang perlu dimigrasi atau tetap dipertahankan di CHECK constraint `anggota.membership_status` untuk backward compatibility. *(Rekomendasi aman: pertahankan nilai lama di CHECK constraint `anggota` dan tambahkan `'RESIGNED_DEBT'`.)*
2. **Keberadaan rute alias `/admin/kliring` vs `/admin/clearance`**: `App.tsx:234` menggunakan `/admin/clearance` (bukan `/admin/kliring`). Perlu dipastikan apakah sidebar/navigasi memakai `/admin/clearance` saja tanpa perlu mengubah rute.
3. **Detail kolom Tabel 3B untuk `SISA_KLIRING`**: Apakah `SISA_KLIRING` tetap digabung di kolom `closing_loan` pada `monthly_member_summaries` (sesuai `monthly-closing/preview.ts:1717-1745`) dengan badge `RESIGNED_DEBT` + rincian `activeLoanTypes`, atau memerlukan kolom terpisah di tabel `monthly_member_summaries`.
