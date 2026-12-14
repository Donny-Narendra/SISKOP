---
phase: 117
plan: 12
completed_at: 2026-12-14T00:11:03Z
target_db: siskop-db --local (NEVER --remote)
server: npx wrangler pages dev dist --local --port 8788
status: PASS (5/5 Scenarios)
---

# Phase 117 — Empirical Local D1 E2E Verification Report

## Environment & Baseline Snapshot (`siskop-db --local`)
- **Runtime**: `npx wrangler pages dev dist --local --port 8788` (Wrangler `4.171.0`, local D1 binding `env.DB -> siskop-db`)
- **Migrations**: `npx wrangler d1 migrations apply siskop-db --local` -> `No migrations to apply!` (0017 already applied locally)
- **Authentication**: Real HTTP session via `POST /api/auth/login` using temporary synthetic admin (`e2e-admin-117@local.test`), verified through `_middleware.ts` JWT + `siskop_session` cookie.
- **Synthetic Test Fixtures (Deleted Cleanly After E2E)**:
  - Temporary `loan_types` row for `REGULER` (`e2e-lt-reguler-117`, `CASH_ZERO_INTEREST`, max 240 months; existing `PEMBIAYAAN_BARANG` already present)
  - 3 synthetic active members (`e2e-mem-117-a` / `E2E11701`, `e2e-mem-117-b` / `E2E11702`, `e2e-mem-117-c` / `E2E11703`)
  - 1 synthetic admin (`e2e-admin-117@local.test`)
- **Baseline Row Counts (Before E2E)**:
  - `audit_logs`: `0`
  - `loan_schedules`: `0`
  - `loan_repayments`: `0`
  - `loans`: `0`
  - `cash_flow`: `3`
  - `anggota`: `894`
  - `users`: `2`
  - `loan_types`: `5`
  - `sync_versions('active_loans').version`: `1` (`2026-12-13 17:30:35`)
  - `/api/audit-orphan/scan` baseline `summary.totalCount`: `0`

---

## Empirical Scenario Results (5/5 Scenarios)

### Scenario 1 — Approval Tenor 200 Bulan & Paralel Beda Jenis
- **Status**: `PASS`
- **Pinjaman `REGULER` Tenor 200 Bulan (`e2e-mem-117-a`)**:
  - `POST /api/loans` (`principal_amount: 100000199`, `tenor: 200`, `transaction_date: '2026-01-10'`) -> HTTP `201 Created` (`regLoanAId: 1aa5cc97-d703-4f9a-9a17-166dc0a35cf4`)
  - `POST /api/loans/1aa5cc97-d703-4f9a-9a17-166dc0a35cf4/approve` (`disbursed_date: '2026-01-15'`, `first_due_period: '2026-02'`) -> HTTP `200 OK`:
    - `schedulesCount: 0` (0 physical `loan_schedules` rows written!)
    - `virtualSchedulesCount: 200`
    - `loan.monthly_installment: 500000`, `loan.last_installment_amount: 500199`
  - `GET /api/loans/1aa5cc97-d703-4f9a-9a17-166dc0a35cf4`:
    - `schedules.length`: **`200`**
    - First schedule ID: `virt:1aa5cc97-d703-4f9a-9a17-166dc0a35cf4:1` (`500000`)
    - Last schedule ID: `virt:1aa5cc97-d703-4f9a-9a17-166dc0a35cf4:200` (`500199`)
    - Exact integer sum across 200 virtual schedules: **`100000199`**
- **Pinjaman Paralel `PEMBIAYAAN_BARANG` (`e2e-mem-117-a`)**:
  - `POST /api/loans` (`cost_price: 5000000`, `markup_amount: 1000000`, `tenor: 6`, `transaction_date: '2026-02-10'`) -> HTTP `201 Created` (`barangLoanAId: 78c82dbe-939c-419f-afa7-3e86753838f7`)
  - `POST /api/loans/78c82dbe-939c-419f-afa7-3e86753838f7/approve` (`disbursed_date: '2026-02-10'`, `first_due_period: '2026-03'`) -> HTTP `200 OK`
  - Duplicate same-type `REGULER` submission without `refinanced_loan_id` -> rejected cleanly with HTTP **`409 Conflict`**
  - `GET /api/loans?scope=active` -> returned both `1aa5cc97-d703-4f9a-9a17-166dc0a35cf4` (`REGULER`, tenor `200`, `status: 'active'`) and `78c82dbe-939c-419f-afa7-3e86753838f7` (`PEMBIAYAAN_BARANG`, tenor `6`, `status: 'active'`) in parallel for `e2e-mem-117-a`
- **D1 & Sync Invariants**:
  - `COUNT(*) FROM loan_schedules`: `0` -> **`0`** (`delta = 0`)
  - `sync_versions('active_loans').version`: `1` -> **`3`** (+2 after both approvals)

### Scenario 2 — Batch FIFO + Cancel Pembayaran
- **Status**: `PASS`
- **Setup**: Created & approved second `REGULER` loan `regLoanBId` (`e2e-mem-117-b`, `principal_amount: 12000000`, `tenor: 12`, `monthly_installment: 1000000`, `first_due_period: '2026-02'`).
- **Batch FIFO (`POST /api/loans/repayments`, `action: 'batch_fifo'`)**:
  - Payload: `batch_ref: 'PINJ-E2E-BATCH-117'`, `cutoff_year: 2026`, `cutoff_month: 2`, `effective_date: '2026-02-28'`, `items: [{ loan_id: regLoanAId }, { loan_id: regLoanBId }]`
  - HTTP Response: **`200 OK`** (`totalSuccess: 2`, `totalAmountCollected: 1500000`, `cashFlowRefs: ['PINJ-E2E-BATCH-117']`)
  - `cash_flow` (`reference_id = 'PINJ-E2E-BATCH-117'`): **`1` consolidated row** (`id: c6b52f5c-4a59-4b46-b6f3-1af5a43afa35`, `direction: 'in'`, `category: 'loan_repayment'`, `amount: 1500000`, `transaction_date: '2026-02-28'`)
  - `regLoanA` post-batch: `remaining_principal: 99500199`, `paid_terms_count: 1`, `next_unpaid_period: '2026-03'`
- **Cancel Pembayaran (`POST /api/loans/repayments`, `action: 'cancel_pembayaran'`)**:
  - Payload: `schedule_id: 'virt:1aa5cc97-d703-4f9a-9a17-166dc0a35cf4:1'`
  - HTTP Response: **`200 OK`** (`reversedAmount: 500000`, `remainingPrincipal: 100000199`)
  - `regLoanA` post-cancel: `remaining_principal: 100000199`, `paid_terms_count: 0`, `next_unpaid_period: '2026-02'`, `payment_history_json: '[]'` (restored identically to pre-batch snapshot)
  - Consolidated `cash_flow` (`c6b52f5c-4a59-4b46-b6f3-1af5a43afa35`) amount: `1500000` -> **`1000000`** (reduced by exact 1x installment `500000`)
  - Cancelling remaining `virt:${regLoanBId}:1` (`1000000`) deleted the consolidated `cash_flow` row cleanly (`0` rows remaining for `PINJ-E2E-BATCH-117`)

### Scenario 3 — Pelunasan FIFO Setelah Tunggakan
- **Status**: `PASS`
- **Setup**: Created & approved `REGULER` loan `loanCId` (`e1d696c8-aeaa-4039-9b12-25a8e5ef214e`, `principal_amount: 6000000`, `tenor: 6`, `first_due_period: '2026-02'`, `next_unpaid_period: '2026-02'`) — multi-month overdue relative to `2026-12-14`.
- **Payment 1 (`POST /api/loans/repayments`, `action: 'pay'`, `effective_date: '2026-12-14'`, `payment_method: 'potong_gaji'`)**:
  - HTTP Response: **`200 OK`** (`totalPaid: 1000000`)
  - Closed oldest unpaid term sequentially: `from_term: 1, to_term: 1`, `ref: 'KW2612-E59DFB'`, `remaining_principal: 5000000`, `paid_terms_count: 1`, `next_unpaid_period: '2026-03'` (zero skipped months)
- **Payment 2 (`POST /api/loans/repayments`, `action: 'pay'`, `effective_date: '2026-12-14'`, `payment_method: 'potong_gaji'`)**:
  - HTTP Response: **`200 OK`** (`totalPaid: 1000000`)
  - Closed next oldest term: `from_term: 2, to_term: 2`, `ref: 'KW2612-56DF82'`, `remaining_principal: 4000000`, `paid_terms_count: 2`, `next_unpaid_period: '2026-04'`

### Scenario 4 — Kompensasi Top-Up Jenis Sama
- **Status**: `PASS`
- **Action**:
  - `POST /api/loans` (`member_id: 'e2e-mem-117-a'`, `loan_type_code: 'REGULER'`, `principal_amount: 120000000`, `tenor: 200`, `refinanced_loan_id: '1aa5cc97-d703-4f9a-9a17-166dc0a35cf4'`, `transaction_date: '2026-04-10'`, `first_due_period: '2026-05'`) -> HTTP `201 Created` (`newTopupLoanId: 95ecb012-8c3d-42e2-b09d-4952e2113b38`)
  - `POST /api/loans/95ecb012-8c3d-42e2-b09d-4952e2113b38/approve` (`disbursed_date: '2026-04-10'`, `first_due_period: '2026-05'`) -> HTTP **`200 OK`** (no `uq_loans_active_member_type` constraint violation; `refinancedSettlement: { totalAmount: 100000199, settledLoanIds: ['1aa5cc97-d703-4f9a-9a17-166dc0a35cf4'], settledLoanNumbers: ['LN2601-0001'] }`)
- **D1 & Active Scope Verification**:
  - Old `REGULER` loan (`1aa5cc97-d703-4f9a-9a17-166dc0a35cf4`):
    - `status`: `'paid'`
    - `remaining_principal`: `0`
    - `next_unpaid_period`: `null`
    - `closed_reason`: `'TOPUP_SETTLED'`
    - `payment_history_json`: **1 range entry** (`kind: 'KOMPENSASI_TOPUP'`, `from_term: 1`, `to_term: 200`, `amount: 100000199`, `ref: 'PINJ-TOPUP-2026-04-LN2604-0001-LN2601-0001'`)
  - `GET /api/loans?scope=active`:
    - Old `REGULER` loan (`1aa5cc97-d703-4f9a-9a17-166dc0a35cf4`) is **absent**
    - New Top-Up `REGULER` loan (`95ecb012-8c3d-42e2-b09d-4952e2113b38`) is `'active'`
    - Parallel `PEMBIAYAAN_BARANG` loan (`78c82dbe-939c-419f-afa7-3e86753838f7`) remains `'active'`

### Scenario 5 — Audit Kebersihan D1 (`audit_logs`, `loan_schedules`, `loan_repayments`, & `audit-orphan/scan`)
- **Status**: `PASS`
- `GET /api/audit-orphan/scan` after all 4 scenarios: `summary.totalCount: 0`, `items.length: 0` (delta = **`0`**; 0 false-positives across Top-Up, batch FIFO, cancel pembayaran, and virtual schedules).
- Legacy/Audit Table Deltas across all 5 scenarios:
  - `audit_logs`: `0` before -> `0` after (**delta = `0`**)
  - `loan_schedules`: `0` before -> `0` after (**delta = `0`**)
  - `loan_repayments`: `0` before -> `0` after (**delta = `0`**)

---

## Local D1 Cleanup, Server Shutdown, & Rp 0 Reconciliation Verification
- Local `wrangler pages dev` background job stopped cleanly and port `8788` verified free (`Get-NetTCPConnection -LocalPort 8788` returned empty).
- All synthetic E2E fixtures (`cash_flow`, `loans`, `anggota`, `loan_types`, `users`) deleted and `sync_versions('active_loans')`, `dashboard_metrics`, and `fiscal_monthly_summaries` restored to exact baseline:
  - `audit_logs`: `0` | `loan_schedules`: `0` | `loan_repayments`: `0` | `loans`: `0` | `cash_flow`: `3` | `anggota`: `894` | `users`: `2` | `loan_types`: `5`
  - `sync_versions('active_loans')`: `version = 1`, `updated_at = '2026-12-13 17:30:35'`
  - `dashboard_metrics`: `today_date = '2026-12-12'`, `active_loans_count = 0`, `active_loans_balance = 0`, `paid_off_loans_year_count = 0`, `wajib_unpaid_count = 894`, `updated_at = '2026-12-12T01:18:25.198Z'`
- `node scripts/backfill-three-engines.mjs` (`--local` only) exited `0`:
  - `Mesin 1 (loans): scanned=0, updated=0`
  - `Mesin 2 (member_deposits): scanned=1, updated=0`
  - `Mesin 3 (flexible_credits): scanned=0, updated=0`
  - `Mesin 1 (loans.remaining_principal)`: Legacy `Rp 0` | New `Rp 0` | Diff **`Rp 0`**
  - `Mesin 2 (member_deposits:WAJIB)`: Legacy `Rp 150.000` | New `Rp 150.000` | Diff **`Rp 0`**
  - `Mesin 3 (flexible_credits:BON_TOKO)`: Legacy `Rp 0` | New `Rp 0` | Diff **`Rp 0`**
  - `Mesin 3 (flexible_credits:DANA_TALANGAN)`: Legacy `Rp 0` | New `Rp 0` | Diff **`Rp 0`**
