---
phase: 119
plan: 14
completed_at: 2026-12-14T13:48:04Z
target_db: siskop-db --local (NEVER --remote)
server: npx wrangler pages dev dist --local --port 8788
status: PASS (7/7 Scenarios)
---

# Phase 119 — Empirical Local D1 E2E Verification Report

## Environment & Baseline Snapshot (`siskop-db --local`)
- **Build & Migrations**:
  - `npm run build` -> exit `0` (`vite v8.3.1`, `2319 modules transformed`)
  - `npx wrangler d1 migrations list siskop-db --local` -> `No migrations to apply!` (`0018_phase119_clearance_closing_shu.sql` already applied locally; never `--remote`)
- **Runtime**: `npx wrangler pages dev dist --local --port 8788` (Wrangler `4.171.0`, local D1 binding `env.DB -> siskop-db`)
- **Authentication**: Real HTTP session via `POST http://127.0.0.1:8788/api/auth/login` using synthetic PBKDF2-SHA256 (`100,000` iterations) admin account (`e2e-admin-119@local.test`).
- **Synthetic Test Fixtures (Deleted Cleanly After E2E)**:
  - 1 synthetic admin user (`e2e-admin-119`)
  - 2 synthetic products (`e2e-prod-119-a` / `E2E119-PROD-A`, `buy_price = 200000`, `sell_price = 1000000`; `e2e-prod-119-b` / `E2E119-PROD-B`, `buy_price = 80000`, `sell_price = 100000`)
  - 6 synthetic members (`e2e-mem-119-a` .. `e2e-mem-119-f` / `E2E11901` .. `E2E11906`, `take_home_pay = 12000000`)
- **Baseline Row Counts (Before E2E)**:
  - `audit_logs`: `0`
  - `member_settlements`: `0` | `flexible_credits`: `0` | `loans`: `0` | `member_deposits`: `1`
  - `monthly_closings`: `0` | `monthly_member_summaries`: `0`
  - `fiscal_year_closings`: `0` | `shu_member_distributions`: `0` | `rat_shu_settings`: `0`
  - `deposit_transactions`: `2` | `loan_schedules`: `0` | `loan_repayments`: `0`
  - `store_credit_installment_plans`: `0` | `store_credit_schedules`: `0` | `store_credit_payments`: `0`
  - `failed_debits`: `0` | `failed_debit_transactions`: `0` | `member_clearance_logs`: `0`
  - `sales`: `2233` | `sale_items`: `9116` | `stock_movements`: `1` | `cash_flow`: `3`
  - `products`: `1360` | `anggota`: `894` | `users`: `2`
  - `sync_versions`: `8` rows (`anggota` v1, `active_loans` v1, `member_deposits` v1, `flexible_credits` v1, etc.)
  - `dashboard_metrics('default')`: `today_date = '2026-12-12'`, `today_pos_revenue = 0`, `critical_stock_count = 978`
  - `fiscal_monthly_summaries`: `12` rows (`2026-01` .. `2026-12`), `SUM(needs_recalc) = 0`

---

## Empirical Scenario Results (7/7 Scenarios)

### Scenario 1 — Surplus Clearance + BELANJA Exit + Frozen SHU Basis (`e2e-mem-119-a`)
- **Status**: `PASS`
- **Posisi Pra-Kliring (`GET /api/settlements/preview?member_id=e2e-mem-119-a&as_of_date=2027-01-10`)**:
  - Simpanan (`POKOK` Rp 500.000 + `WAJIB` Rp 1.000.000 + `BELANJA` Rp 600.000 + `LEBARAN` Rp 400.000) = **Rp 2.500.000**
  - Kewajiban (`GAJISIPA` sisa Rp 500.000 setelah angsuran Rp 100.000 + `BON_TOKO` Rp 300.000) = **Rp 800.000**
  - `selisih = +1.700.000` (`SURPLUS`)
- **Eksekusi (`POST /api/settlements/process`)**:
  - HTTP `200 OK`: `settlement_type = 'SURPLUS'`, `membership_status = 'RESIGNED'`, `cash_flow_direction = 'out'`, `cash_flow_amount = 1700000`
  - 4/4 `member_deposits` -> `balance = 0`, `status = 'CLOSED'`, `is_terminated = 1`
  - Pinjaman -> `status = 'paid'`, `closed_reason = 'RESIGNATION_SETTLED'`, `remaining_principal = 0`
  - `BON_TOKO` -> `status = 'PAID'`, `remaining_balance = 0`
  - `anggota` -> `membership_status = 'RESIGNED'`, `status = 'nonaktif'`
  - `member_settlements` (`id = 'e865ac8d-ec62-4383-a40a-7c763df1f33c'`): `settlement_type = 'SURPLUS'`, `shu_status = 'PENDING_RAT'`, `shu_basis_savings_json` (`pokok: 500000, wajib: 1000000, belanja: 600000, lebaran: 400000, total: 2500000`), `shu_basis_usaha_json` (`ytd_shopping: 2300000, ytd_loan_margin: 0, ytd_loan_principal_paid: 100000`)
  - `cash_flow` delta = `+1` (`direction = 'out'`); `audit_logs` delta = `0`; legacy tables delta = `0`.

### Scenario 2 — Impas Clearance (`selisih === 0`, `e2e-mem-119-b`)
- **Status**: `PASS`
- **Posisi**: Simpanan (`POKOK` Rp 200.000 + `WAJIB` Rp 300.000 = Rp 500.000) vs Pinjaman (`GAJISIPA` Rp 500.000).
- **Eksekusi (`POST /api/settlements/process`)**:
  - HTTP `200 OK`: `settlement_id = '03fed5d7-79b0-4226-95e6-5b1efbd08c38'`, `settlement_type = 'IMPAS'`, `membership_status = 'RESIGNED'`, `cash_flow_recorded = false` (`cash_flow` delta = `0`), seluruh saldo 3 mesin ditutup ke Rp 0.

### Scenario 3 — Deficit A (`PAY_NOW`, `e2e-mem-119-c`)
- **Status**: `PASS`
- **Posisi**: Simpanan (`POKOK` Rp 100.000 + `WAJIB` Rp 200.000 = Rp 300.000) vs Pinjaman (`GAJISIPA` Rp 800.000) -> Defisit Rp 500.000.
- **Eksekusi (`POST /api/settlements/process`, `deficit_mode: 'PAY_NOW'`)**:
  - HTTP `200 OK`: `settlement_id = '51a97709-7eaa-4579-aa59-6c0af4be5d96'`, `settlement_type = 'DEFICIT_PAID'`, `membership_status = 'RESIGNED'`, `cash_flow_direction = 'in'`, `cash_flow_category = 'Pelunasan Defisit Kliring'`, `cash_flow_amount = 500000` (`cash_flow` delta = `+1`), seluruh saldo 3 mesin ditutup ke Rp 0.

### Scenario 4 — Deficit B (`INSTALLMENT` Waterfall -> `SISA_KLIRING` + `RESIGNED_DEBT` + Active Guards, `e2e-mem-119-d`)
- **Status**: `PASS`
- **Posisi**: Simpanan (`POKOK` Rp 250.000 + `WAJIB` Rp 800.000 = Rp 1.050.000) < Kewajiban (`BON_TOKO` Rp 200.000 + `DANA_TALANGAN` Rp 300.000 + `BAYAR_SENDIRI` Rp 250.000 + `PEMBIAYAAN_BARANG` Rp 550.000 [`2027-01-09`] + `GAJISIPA` Rp 1.000.000 [`2027-01-05`] = Rp 2.300.000; defisit Rp 1.250.000).
- **Guard `due_date` wajib**: `POST /api/settlements/process` tanpa `due_date` -> HTTP **`400 Bad Request`** (`code: 'DUE_DATE_REQUIRED'`).
- **Eksekusi dengan `due_date: '2027-06-30'`**:
  - HTTP `200 OK`: `settlement_type = 'DEFICIT_INSTALLMENT'`, `membership_status = 'RESIGNED_DEBT'`, `cash_flow_recorded = false` (`cash_flow` delta = `0`).
  - **Waterfall deterministik**: `['BON_TOKO', 'DANA_TALANGAN', 'BAYAR_SENDIRI', 'PEMBIAYAAN_BARANG', 'GAJISIPA']` -> `PEMBIAYAAN_BARANG` terserap Rp 300.000 (residual Rp 250.000), `GAJISIPA` terserap Rp 0 (residual Rp 1.000.000), `total_residual = 1250000`.
  - Pinjaman lama -> `status = 'paid'`, `closed_reason = 'CONVERTED_TO_SETTLEMENT_DEBT'`, `remaining_principal = 0`.
  - Piutang bergulir lama -> `status = 'PAID'`, `remaining_balance = 0`.
  - 1 baris baru `SISA_KLIRING` (`id = 'c165bea8-5aab-4065-9811-bdaf9e24a821'`, `status = 'ACTIVE'`, `remaining_balance = 1250000`), tertaut ke `member_settlements.residual_credit_id`, tampil di `GET /api/settlements?view=residual_debts&status=ACTIVE`.
- **Active-Only Guards pada `RESIGNED_DEBT`**:
  - `POST /api/deposits/batch` -> **`403`** (`MEMBER_NOT_ACTIVE`)
  - `POST /api/loans` -> **`403`** (`MEMBER_NOT_ACTIVE`)
  - `POST /api/flexible-credits` (`BON_TOKO`) -> **`403`** (`MEMBER_NOT_ACTIVE`)
  - `POST /api/flexible-credits` (`DANA_TALANGAN`) -> **`403`** (`MEMBER_NOT_ACTIVE`)
  - `POST /api/flexible-credits` (`SISA_KLIRING`) -> **`400`** (`SISA_KLIRING_ADDITION_FORBIDDEN`)
  - `POST /api/pos/checkout` (`paid_deposit`) -> **`403`** (`MEMBER_NOT_ACTIVE`)
  - `POST /api/pos/checkout` (`paid_credit`) -> **`403`** (`MEMBER_NOT_ACTIVE`)
  - `POST /api/pos/checkout` (tunai murni Rp 100.000) -> **`201 Created`** (`PASS`).

### Scenario 5 — Partial `SISA_KLIRING` Repayment & Monthly Closing 3-Status Tabel 3B (`Aktiva = Passiva` Rp 0)
- **Status**: `PASS`
- **Angsuran ke-1 (`POST /api/flexible-credits/installments`, Rp 450.000 pada `2027-01-20`)**:
  - HTTP `200 OK`: `installmentNumber = 1`, `remaining_balance = 800000`, `status = 'ACTIVE'`, `anggota.membership_status` tetap `'RESIGNED_DEBT'`.
- **Monthly Closing `2027-01` (Bulan M) & `2027-02` (Bulan M+1)**:
  - `GET /api/monthly-closing/preview` & `POST /api/monthly-closing/save` (`2027-01` & `2027-02`) -> HTTP `200 OK`.
  - Di `2027-02` (M+1): Member A/B/C (`RESIGNED` lunas di `2027-01`) otomatis hilang; Member D hadir dengan `memberStatus = 'RESIGNED_DEBT'`, `closingSavingsTotal = 0` (keluar dari Tabel 3A simpanan), dan `closingSisaKliring = 800000` (tampil di Tabel 3B).
  - Neraca `2027-01` dan `2027-02`: `totalAssets - totalPassiva` = **Rp 0**.

### Scenario 6 — Final `SISA_KLIRING` Payoff (`RESIGNED_DEBT -> RESIGNED`), Cancel Revert, & M+1 Auto-Drop
- **Status**: `PASS`
- **Pelunasan Sisa Rp 800.000 (`2027-03-10`)**:
  - HTTP `200 OK`: `status = 'PAID'`, `remaining_balance = 0`, `membershipStatusUpdated = 'RESIGNED'`, `sync_versions('anggota')` naik `5 -> 6`.
- **Test `cancel_installment` (angsuran ke-2)**:
  - HTTP `200 OK`: `status = 'ACTIVE'`, `remaining_balance = 800000`, `membershipStatusUpdated = 'RESIGNED_DEBT'`, `sync_versions('anggota')` naik `6 -> 7`, `anggota.membership_status` kembali `'RESIGNED_DEBT'`.
- **Pelunasan Ulang Rp 800.000 (`2027-03-12`)**:
  - HTTP `200 OK`: `status = 'PAID'`, `membershipStatusUpdated = 'RESIGNED'`.
- **Monthly Closing Bulan Pelunasan (`2027-03`) & Bulan +1 (`2027-04`)**:
  - `2027-03`: Member D tampil dengan `memberStatus = 'RESIGNED'`, `closingSisaKliring = 0`, `closingLoan = 0`, `totalAssets - totalPassiva` = **Rp 0**.
  - `2027-04`: Member D otomatis hilang sepenuhnya (*auto-dropped*) dari `memberSummaries`, `totalAssets - totalPassiva` = **Rp 0**.

### Scenario 7 — RAT Ex-Member SHU (`PENDING_RAT`), `KOMPENSASI_SHU`, `ACCRUED_PAYABLE`, Y+1 Exclusion, & Loan Pruning
- **Status**: `PASS`
- **Setup & Preview RAT 2027 (`GET /api/year-end/preview?year=2027`)**:
  - `netShuAmount = 6570000` (> 0).
  - 5 eks-anggota `PENDING_RAT` (`e2e-mem-119-a/b/c/d` `RESIGNED` & `e2e-mem-119-f` `RESIGNED_DEBT` dengan `SISA_KLIRING = 50000`) terhitung via `shu_basis_savings_json` & `shu_basis_usaha_json`.
  - Member F memiliki `activeSisaKliring = 50000`, `sisaKliringDeduction = 50000`, `netShuPayable > 0`.
- **Eksekusi RAT 2027 (`POST /api/year-end/close`, `CREDIT_SAVINGS -> BELANJA`, `exMemberUnclaimedShuMode: 'ACCRUED_PAYABLE'`)**:
  - HTTP `200 OK`: `totalSisaKliringOffset = 50000`, `upgradedToResignedCount = 1`, `shuAccruedPayable = 3253847`, `prunedLoansCount = 7`.
  - Member E (`ACTIVE`) terkredit ke `member_deposits` (`BELANJA`, `balance = 269262`) via Engine 2 dengan **0** baris writes ke `deposit_transactions`.
  - Member F (`SISA_KLIRING = 50000`) lunas via `method = 'KOMPENSASI_SHU'` (`status = 'PAID'`, `remaining_balance = 0`) dan `anggota.membership_status` otomatis naik `RESIGNED_DEBT -> RESIGNED`.
  - `GET /api/reports/financial?startDate=2027-12-01&endDate=2027-12-31`: `balanceSheet.shuAccruedPayable = 3253847`, `balanceSheet.isBalanced = true`.
  - `GET /api/monthly-closing/preview?year=2027&month=12`: `shuAccruedPayable = 3253847`, `totalAssets - totalPassiva = 0`.
  - Klaim Titipan SHU Member A (`POST /api/year-end`, `action: 'claim_accrued_shu'`, `amount_paid = 1206485`) -> `balanceSheet.shuAccruedPayable` turun tepat menjadi `2047362` (`3253847 - 1206485`) dan `balanceSheet.isBalanced = true`.
- **Eksklusi RAT Tahun Y+1 (`GET /api/year-end/preview?year=2028`)**:
  - `0` eks-anggota yang sudah terdistribusi/tertitip muncul kembali di RAT 2028.
- **Pruning Arsip Pinjaman**:
  - Seluruh 7 pinjaman `paid` tahun buku `2027` ter-prune `monthly_summary_json = '{}'` sementara `yearly_summary_json` tetap memuat arsip `'2027'`.

---

## Backfill Reconciliation (`node scripts/backfill-three-engines.mjs`) & Cleanup
- **Sebelum Cleanup (dengan data aktif & arsip kliring Phase 119 di D1 lokal)** -> exit code **`0`**:
  - `Mesin 1 (loans.remaining_principal)` | Diff: **`Rp 0`**
  - `Mesin 1 (loans:INTERNAL)` | Diff: **`Rp 0`**
  - `Mesin 2 (member_deposits:INTERNAL)` | Legacy: `Rp 1.459.651` | New: `Rp 1.459.651` | Diff: **`Rp 0`**
  - `Mesin 2 (member_deposits:WAJIB:PRE_CUTOVER)` | Legacy: `Rp 150.000` | New: `Rp 150.000` | Diff: **`Rp 0`**
  - `Mesin 3 (flexible_credits:INTERNAL:BON_TOKO)` | Diff: **`Rp 0`**
  - `Mesin 3 (flexible_credits:INTERNAL:DANA_TALANGAN)` | Diff: **`Rp 0`**
  - `Mesin 3 (flexible_credits:INTERNAL:BAYAR_SENDIRI)` | Diff: **`Rp 0`**
  - `Mesin 3 (flexible_credits:INTERNAL:SISA_KLIRING)` | Diff: **`Rp 0`**
  - `Mesin 3 (flexible_credits:BON_TOKO:PRE_CUTOVER)` | Diff: **`Rp 0`**
  - `Mesin 3 (flexible_credits:DANA_TALANGAN:PRE_CUTOVER)` | Diff: **`Rp 0`**
- **Shutdown & Pembersihan Baseline**:
  - Server `npx wrangler pages dev dist --local --port 8788` dihentikan dan port `8788` terkonfirmasi kosong.
  - Seluruh baris sintetis E2E dihapus dan `sync_versions`, `dashboard_metrics`, `fiscal_monthly_summaries`, serta seluruh 51 tabel D1 terverifikasi identik dengan snapshot baseline (`matchesBaselineCounts: true`, `matchesBaselineSync: true`, `matchesBaselineDashboard: true`, `matchesBaselineFiscalSummaries: true`).
- **Sesudah Cleanup (`node scripts/backfill-three-engines.mjs`)** -> exit code **`0`** (`0` selisih di seluruh 10 gerbang rekonsiliasi, `0` row writes ke `audit_logs`).
