---
phase: 118
plan: 16
completed_at: 2026-12-14T04:40:54Z
target_db: siskop-db --local (NEVER --remote)
server: npx wrangler pages dev dist --local --port 8788
status: PASS (6/6 Scenarios)
---

# Phase 118 — Empirical Local D1 E2E Verification Report

## Environment & Baseline Snapshot (`siskop-db --local`)
- **Build & Migrations**:
  - `npm run build` -> exit `0` (`vite v8.3.1`, `2318 modules transformed`)
  - `npx wrangler d1 migrations apply siskop-db --local` -> `No migrations to apply!` (`0017` already applied locally; never `--remote`)
- **Runtime**: `npx wrangler pages dev dist --local --port 8788` (Wrangler `4.171.0`, local D1 binding `env.DB -> siskop-db`)
- **Authentication**: Real HTTP sessions via `POST http://127.0.0.1:8788/api/auth/login` using temporary PBKDF2-SHA256 (`100,000` iterations) synthetic accounts (`e2e-admin-118@local.test` role `admin`, and `e2e-operator-118@local.test` role `operator` with `can_access_pos = 1`).
- **Synthetic Test Fixtures (Deleted Cleanly After E2E)**:
  - 2 synthetic users (`e2e-admin-118`, `e2e-op-118`)
  - 2 synthetic active members (`e2e-mem-118-a` / `E2E11801`, `e2e-mem-118-b` / `E2E11802`, `take_home_pay = 10000000`)
  - 1 synthetic product (`e2e-prod-118` / `E2E118-PROD`, `sell_price = 50000`, `buy_price = 40000`, `stock = 100`, `min_stock_alert = 5`)
- **Baseline Row Counts (Before E2E)**:
  - `audit_logs`: `0`
  - `flexible_credits`: `0`
  - `store_credit_installment_plans`: `0`
  - `store_credit_schedules`: `0`
  - `store_credit_payments`: `0`
  - `failed_debits`: `0`
  - `failed_debit_transactions`: `0`
  - `sales`: `2233` | `sale_items`: `9116` | `stock_movements`: `1`
  - `cash_flow`: `3`
  - `products`: `1360` | `anggota`: `894` | `users`: `2`
  - `sync_versions('flexible_credits')`: `version = 1`, `updated_at = '2026-12-13 17:30:35'`
  - `dashboard_metrics('default')`: `today_date = '2026-12-12'`, `today_pos_revenue = 0`, `critical_stock_count = 978`, `updated_at = '2026-12-12T01:18:25.198Z'`
  - `fiscal_monthly_summaries`: `12` rows (`2026-01` .. `2026-12`), `SUM(needs_recalc) = 0`

---

## Empirical Scenario Results (6/6 Scenarios)

### Skenario 1 — `BAYAR_SENDIRI` Akumulasi + `Angsuran ke-n` + Siklus Baru + Guard `400` di `/api/loans`
- **Status**: `PASS`
- **Penolakan di Mesin 1 (`POST /api/loans`)**:
  - Payload: `{ member_id: 'e2e-mem-118-a', loan_type: 'BAYAR_SENDIRI', principal_amount: 2000000, tenor: 6 }`
  - HTTP Response: **`400 Bad Request`** (`code: 'USE_FLEXIBLE_CREDITS_ENGINE'`, `redirect_endpoint: '/api/flexible-credits'`)
- **Pencairan Awal (`POST /api/flexible-credits`)**:
  - Payload: `{ member_id: 'e2e-mem-118-a', credit_type: 'BAYAR_SENDIRI', amount: 2000000, transaction_date: '2026-12-01', due_date: '2026-12-31' }`
  - HTTP Response: **`201 Created`** (`cycle1Id = '0a90a69e-55a7-45e8-9819-1ebc42a833d4'`, `remaining_balance = 2000000`, `addition_count = 1`, `installment_count = 0`)
  - D1 `cash_flow`: `1` row `direction = 'out'`, `category = 'PENCAIRAN_BAYAR_SENDIRI'`, `amount = 2000000`, `reference_id = 'BS-261201-E6D1AE'`
- **Angsuran ke-1 (`POST /api/flexible-credits/0a90a69e-55a7-45e8-9819-1ebc42a833d4/installments`)**:
  - Payload: `{ amount: 500000, transaction_date: '2026-12-05', method: 'tunai' }`
  - HTTP Response: **`200 OK`** (`installmentNumber = 1`, `remaining_balance = 1500000`, `status = 'ACTIVE'`)
  - D1 `cash_flow`: `1` row `direction = 'in'`, `category = 'ANGSURAN_BAYAR_SENDIRI'`, `amount = 500000`, `reference_id = 'ANG-BS-261205-8DDB6C'`
- **Penambahan Akumulatif (`POST /api/flexible-credits`)**:
  - Payload: `{ member_id: 'e2e-mem-118-a', credit_type: 'BAYAR_SENDIRI', amount: 1000000, transaction_date: '2026-12-10', due_date: '2027-01-31' }`
  - HTTP Response: **`200 OK`** — tetap **1 baris `ACTIVE`** (`id = '0a90a69e-55a7-45e8-9819-1ebc42a833d4'`, `remaining_balance = 2500000`, `total_principal_accumulated = 3000000`, `addition_count = 2`, `due_date = '2027-01-31'`)
  - D1 `cash_flow`: `1` row `direction = 'out'`, `category = 'PENCAIRAN_BAYAR_SENDIRI'`, `amount = 1000000` (HANYA nominal tambahan baru, `reference_id = 'BS-261210-56118A'`)
- **Pelunasan Angsuran ke-2 (`POST /api/flexible-credits/0a90a69e-55a7-45e8-9819-1ebc42a833d4/installments`)**:
  - Payload: `{ amount: 2500000, transaction_date: '2026-12-12', method: 'transfer' }`
  - HTTP Response: **`200 OK`** (`installmentNumber = 2`, `status = 'PAID'`, `remaining_balance = 0`, `closed_at = '2026-12-12'`)
  - `GET /api/flexible-credits?scope=active&member_id=e2e-mem-118-a&credit_type=BAYAR_SENDIRI`: `credits.length = 0` (siklus lunas keluar dari scope aktif)
- **Pembukaan Siklus Baru (`POST /api/flexible-credits`)**:
  - Payload: `{ member_id: 'e2e-mem-118-a', credit_type: 'BAYAR_SENDIRI', amount: 750000, transaction_date: '2026-12-13', due_date: '2027-02-15' }`
  - HTTP Response: **`201 Created`** (`id = 'e7f1a18e-86c3-4af6-b00f-18e4da0a13b8'`, `addition_count = 1`, `installment_count = 0`, `remaining_balance = 750000`)

### Skenario 2 — POS `BON_TOKO` + Overdue On-the-Spot Admin Override
- **Status**: `PASS`
- **Baseline Pra-POS**: `sync_versions('flexible_credits').version = 6`, `COUNT(*) FROM cash_flow = 8`.
- **Checkout 1 (Operator, Jatuh Tempo Lampau `2026-01-10`)**:
  - `POST /api/pos/checkout` (`member_id: 'e2e-mem-118-b'`, `paid_credit: 150000`, `transaction_date: '2026-12-14'`, `credit_due_date: '2026-01-10'`)
  - HTTP Response: **`201 Created`** (`sale_number: 'POS2612-0002'`, `flexible_credit.id: 'fd16a601-4b2c-4768-ba9e-ba8e56be02c9'`, `credit_type: 'BON_TOKO'`, `remaining_balance: 150000`, `due_date: '2026-01-10'`)
  - `cash_flow` delta: **`0`** (`8 -> 8`, 0 baris `cash_flow` untuk porsi Bon Toko)
  - `sync_versions('flexible_credits').version`: **`6 -> 6`** (tidak berubah)
- **Checkout 2 Tanpa Override Admin (Operator)**:
  - `POST /api/pos/checkout` (`paid_credit: 50000`, `credit_due_date: '2027-01-20'`) tanpa `admin_override_auth`
  - HTTP Response: **`409 Conflict`** (`code: 'OVERDUE_ADMIN_APPROVAL_REQUIRED'`, `remaining_balance: 150000`, `due_date: '2026-01-10'`)
- **Checkout 2 Dengan Password Admin Salah**:
  - `admin_override_auth: { email: 'e2e-admin-118@local.test', password: 'WrongPassword!123', reason: 'Coba password salah' }`
  - HTTP Response: **`403 Forbidden`** (`code: 'INVALID_ADMIN_OVERRIDE_CREDENTIALS'`)
- **Checkout 2 Dengan On-the-Spot Admin Auth Valid**:
  - `admin_override_auth: { email: 'e2e-admin-118@local.test', password: '<VALID>', reason: 'Persetujuan kasir darurat E2E' }`, `credit_due_date: '2027-01-20'`
  - HTTP Response: **`201 Created`** (`sale_number: 'POS2612-0003'`, `flexible_credit.remaining_balance: 200000`, `flexible_credit.due_date: '2027-01-20'`)
  - `additions[1]`: `seq = 2`, `prev_rem = 150000`, `new_rem = 200000`, `overdue_override = true`, `prev_due = '2026-01-10'`, `new_due = '2027-01-20'`, `approved_by = 'E2E Admin 118'`, `reason = 'Persetujuan kasir darurat E2E'`
  - `sync_versions('flexible_credits').version`: tetap **`6`** | `cash_flow` delta: tetap **`0`** (`8 -> 8`)
  - `users.active_session_id` operator tetap utuh & `GET /api/auth/me` (cookie operator) -> **`200 OK`** (`e2e-operator-118@local.test`)

### Skenario 3 — `DANA_TALANGAN` + `cancel_installment` + Guard `409 Conflict`
- **Status**: `PASS`
- **Penambahan `DANA_TALANGAN` (`POST /api/flexible-credits`)**:
  - `amount: 500000`, `due_date: '2026-12-31'` -> HTTP **`201 Created`** (`talId = 'b385be80-2000-485a-a66c-7318c74a9004'`)
  - D1 `cash_flow`: `1` row `out` (`id = 'b242e429-8944-4de7-8bff-16f6f9ed9b6e'`, `category = 'TALANGAN_GAGAL_DEBET'`, `amount = 500000`)
- **Pelunasan ke-1 (`POST /api/flexible-credits/b385be80-2000-485a-a66c-7318c74a9004/installments`)**:
  - `amount: 500000` -> HTTP **`200 OK`** (`status = 'PAID'`, `remaining_balance = 0`)
  - D1 `cash_flow`: `1` row `in` (`id = '0adc5c78-b7d5-4996-91f0-7b53ffa25a2a'`, `category = 'PELUNASAN_GAGAL_DEBET'`, `amount = 500000`)
- **Pembatalan Angsuran (`action = 'cancel_installment'`)**:
  - HTTP **`200 OK`** -> `status` kembali `'ACTIVE'`, `remaining_balance = 500000`, `cashFlowReversalAction = 'deleted'`, `cash_flow` `in` tersisa = **`0`** baris
- **Guard `409 Conflict` Pembatalan Siklus `PAID` Saat Ada Siklus `ACTIVE` Baru**:
  - Pelunasan ulang `talId` -> `PAID`; buka siklus `ACTIVE` baru (`talNewId = '7819b8ee-82db-4a25-a2fe-ccd266b5e962'`, `amount: 250000`); lalu `cancel_installment` pada `talId`
  - HTTP Response: **`409 Conflict`** (`code: 'ACTIVE_FLEXIBLE_CREDIT_CYCLE_CONFLICT'`, `conflictCreditId: '7819b8ee-82db-4a25-a2fe-ccd266b5e962'`)

### Skenario 4 — Guard `SISA_KLIRING` (`400 Bad Request`)
- **Status**: `PASS`
- `POST /api/flexible-credits` dengan `credit_type: 'SISA_KLIRING'`, `amount: 100000`, `due_date: '2026-12-31'`
- HTTP Response: **`400 Bad Request`** (`code: 'SISA_KLIRING_ADDITION_FORBIDDEN'`, `error: 'Penambahan utang baru dilarang untuk SISA_KLIRING.'`)

### Skenario 5 — Kebersihan D1 & Orphan Audit (`GET /api/audit-orphan/scan`)
- **Status**: `PASS`
- `GET /api/audit-orphan/scan` (dengan 5 siklus `flexible_credits`, 2 transaksi `sales`, dan `cash_flow` aktif):
  - `summary.totalCount = 0`, `cashFlowOrphanCount = 0`, `orphanDeleteCount = 0`, `missingSyncCount = 0` (**0 false positives**)
- **Delta Tabel Legacy & `audit_logs` Selama E2E**:
  - `audit_logs`: `0 -> 0` (**delta = `0`**)
  - `store_credit_installment_plans`: `0 -> 0` (**delta = `0`**)
  - `store_credit_schedules`: `0 -> 0` (**delta = `0`**)
  - `store_credit_payments`: `0 -> 0` (**delta = `0`**)
  - `failed_debits`: `0 -> 0` (**delta = `0`**)
  - `failed_debit_transactions`: `0 -> 0` (**delta = `0`**)

### Skenario 6 — Rekonsiliasi `node scripts/backfill-three-engines.mjs` (Sebelum & Sesudah Cleanup)
- **Status**: `PASS`
- **Sebelum Cleanup (dengan 5 baris E2E `flexible_credits` aktif & lunas di D1 lokal)** -> exit code **`0`**:
  - `Mesin 1 (loans.remaining_principal)` | Legacy: `Rp 0` | New: `Rp 0` | Diff: **`Rp 0`**
  - `Mesin 2 (member_deposits:WAJIB)` | Legacy: `Rp 150.000` | New: `Rp 150.000` | Diff: **`Rp 0`**
  - `Mesin 3 (flexible_credits:INTERNAL:BON_TOKO)` | Legacy: `Rp 200.000` | New: `Rp 200.000` | Diff: **`Rp 0`**
  - `Mesin 3 (flexible_credits:INTERNAL:DANA_TALANGAN)` | Legacy: `Rp 250.000` | New: `Rp 250.000` | Diff: **`Rp 0`**
  - `Mesin 3 (flexible_credits:INTERNAL:BAYAR_SENDIRI)` | Legacy: `Rp 750.000` | New: `Rp 750.000` | Diff: **`Rp 0`**
  - `Mesin 3 (flexible_credits:INTERNAL:SISA_KLIRING)` | Legacy: `Rp 0` | New: `Rp 0` | Diff: **`Rp 0`**
  - `Mesin 3 (flexible_credits:BON_TOKO:PRE_CUTOVER)` | Legacy: `Rp 0` | New: `Rp 0` | Diff: **`Rp 0`**
  - `Mesin 3 (flexible_credits:DANA_TALANGAN:PRE_CUTOVER)` | Legacy: `Rp 0` | New: `Rp 0` | Diff: **`Rp 0`**

---

## Local D1 Cleanup, Server Shutdown, & Post-Cleanup Baseline Verification
- Daemon `npx wrangler pages dev dist --local --port 8788` dihentikan dan port `8788` tidak lagi berstatus `LISTEN`.
- Seluruh baris sintetis E2E (`cash_flow`, `stock_movements`, `sale_items`, `sales`, `flexible_credits`, `products`, `anggota`, `users`) dihapus serta `sync_versions`, `dashboard_metrics`, dan `fiscal_monthly_summaries` dipulihkan persis ke baseline:
  - `matchesBaselineCounts: true`, `matchesBaselineSync: true`, `matchesBaselineDashboard: true`, `fiscal_monthly_summaries`: `12` baris (`SUM(needs_recalc) = 0`)
  - `audit_logs: 0`, `flexible_credits: 0`, `sales: 2233`, `sale_items: 9116`, `stock_movements: 1`, `cash_flow: 3`, `products: 1360`, `anggota: 894`, `users: 2`
- **Sesudah Cleanup (`node scripts/backfill-three-engines.mjs`)** -> exit code **`0`**:
  - `Mesin 1 (loans.remaining_principal)` | Diff: **`Rp 0`**
  - `Mesin 2 (member_deposits:WAJIB)` | Diff: **`Rp 0`**
  - `Mesin 3 (flexible_credits:INTERNAL:BON_TOKO)` | Diff: **`Rp 0`**
  - `Mesin 3 (flexible_credits:INTERNAL:DANA_TALANGAN)` | Diff: **`Rp 0`**
  - `Mesin 3 (flexible_credits:INTERNAL:BAYAR_SENDIRI)` | Diff: **`Rp 0`**
  - `Mesin 3 (flexible_credits:INTERNAL:SISA_KLIRING)` | Diff: **`Rp 0`**
  - `Mesin 3 (flexible_credits:BON_TOKO)` | Diff: **`Rp 0`**
  - `Mesin 3 (flexible_credits:DANA_TALANGAN)` | Diff: **`Rp 0`**
