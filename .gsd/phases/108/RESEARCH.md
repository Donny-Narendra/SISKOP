# Phase 108 Research: Singleton `dashboard_metrics` Table for `/admin` D1 Read Quota Optimization

**Date:** 2026-12-11
**Scope:** Exact table schemas, `/api/dashboard` consumers, all backend mutation endpoints, D1 batch patterns, and frontend `AdminDashboard.tsx` / `cartStore.ts` audit.

---

## 1. Schema Verification & Singleton Column Design

### Verified Source Table Columns

| Table | Source Migration | Verified Columns Relevant to `/admin` |
|---|---|---|
| `products` | `migrations/0003_pos_cashflow_closing.sql:21-34` | `id`, `stock INTEGER NOT NULL DEFAULT 0`, `min_stock_alert INTEGER NOT NULL DEFAULT 5`, `is_active INTEGER NOT NULL DEFAULT 1` |
| `sales` | `migrations/0003_pos_cashflow_closing.sql:234-256` | `id`, `total_amount INTEGER NOT NULL DEFAULT 0`, `paid_deposit INTEGER NOT NULL DEFAULT 0`, `paid_credit INTEGER NOT NULL DEFAULT 0`, `sale_status TEXT NOT NULL DEFAULT 'completed'`, `transaction_date TEXT NOT NULL DEFAULT (date('now'))`, `created_at TEXT` |
| `parked_notes` | `migrations/0003_pos_cashflow_closing.sql:278-292` | `id`, `status TEXT NOT NULL DEFAULT 'parked'` (`parked`\|`resumed`\|`expired`\|`cancelled`), `expires_at TEXT` |
| `loans` | `migrations/0002_members_savings_loans.sql:159-201` | `id`, `member_id TEXT`, `amount INTEGER`, `principal_amount INTEGER`, `sisa_pinjaman INTEGER`, `status TEXT`, `disbursed_at TEXT`, `created_at TEXT`, `updated_at TEXT` |
| `loan_schedules` | `migrations/0002_members_savings_loans.sql:207-220` | `id`, `loan_id TEXT`, `due_date TEXT`, `target_amount INTEGER`, `paid_amount INTEGER`, `status TEXT` (`unpaid`\|`partial`\|`paid`) |
| `loan_repayments` | `migrations/0002_members_savings_loans.sql:225-241` | `id`, `loan_id TEXT`, `schedule_id TEXT`, `amount_paid INTEGER`, `transaction_date TEXT`, `payment_date TEXT`, `period_year`, `period_month` |
| `deposit_types` | `migrations/0002_members_savings_loans.sql:54-66` | `id`, `code TEXT NOT NULL UNIQUE`, `name TEXT NOT NULL` |
| `member_deposits` | `migrations/0002_members_savings_loans.sql:101-109` & `migrations/0004_member_deposits_balance.sql:3` | `id`, `member_id TEXT`, `deposit_type_id TEXT`, `is_terminated INTEGER`, `balance INTEGER NOT NULL DEFAULT 0` |
| `deposit_transactions` | `migrations/0002_members_savings_loans.sql:114-131` | `id`, `member_deposit_id TEXT`, `amount INTEGER`, `transaction_type TEXT`, `for_month INTEGER`, `for_year INTEGER`, `period_month INTEGER`, `period_year INTEGER`, `transaction_date TEXT` |
| `anggota` | `migrations/0002_members_savings_loans.sql:12-43` | `id`, `status TEXT NOT NULL DEFAULT 'aktif'` (`aktif`\|`nonaktif`), `membership_status TEXT NOT NULL DEFAULT 'ACTIVE'` (`ACTIVE`\|`SUSPENDED`\|`PENDING_RESIGNED`\|`READY_TO_RESIGN`\|`RESIGNED`\|`BLOCKED`) |

> **Schema / Query Discrepancy to Note:**
> - `functions/api/dashboard.ts:244` counts critical stock as `WHERE is_active = 1 AND stock <= 5` (hardcoded `5`), whereas `functions/api/products/index.ts:98,119` uses `stock <= min_stock_alert`. Standardizing on `is_active = 1 AND stock <= COALESCE(min_stock_alert, 5)` (or explicitly keeping `<= 5`) must be consistent across both `recalculateDashboardMetrics` and incremental delta checks.
> - `migrations/0010_d1_index_balance_audit.sql:6-14` adds indexes on `cash_flow(reference_id)`, `deposit_transactions(transaction_date)`, `deposit_transactions(reference_id)`, `store_credit_payments(member_id)` and drops redundant `idx_anggota_nrp`, `idx_cash_flow_direction`, `idx_lebaran_cycles_source_type`. Next migration file will be `migrations/0011_dashboard_metrics_singleton.sql`.

### All Consumers of `/api/dashboard`
Verified via global search across `src/`:
1. `src/pages/admin/AdminDashboard.tsx:39` -> `getDashboardOverview(currentMonth, currentYear)`. Renders:
   - `stats.totalPenjualanHariIni` (`AdminDashboard.tsx:145`)
   - `stats.totalPinjamanAktif` (`AdminDashboard.tsx:167`)
   - `totalActiveLoanReceivable` (`AdminDashboard.tsx:173`)
   - `paidOffLoansCount` (`AdminDashboard.tsx:185`)
   - `stats.stokKritis` (`AdminDashboard.tsx:202`)
   - `stats.transaksiTersimpan` (currently buggy: `AdminDashboard.tsx:224` renders `parkedTransactions.length` from `useCart()`, see Section 7)
   - `commitmentStats.deposit.{lunas, belum_lunas}` (`AdminDashboard.tsx:250,254`)
   - `savingsBreakdown.{totalAll, pokok, wajib, belanja, lebaran}` (`AdminDashboard.tsx:265,289,302,315,328`)
   - `commitmentStats.loan.{lunas, belum_lunas, active_loans}` (`AdminDashboard.tsx:343,347,357`)
2. `src/services/koperasiService.ts:623-654` -> `getCommitmentStats(month, year)` calls `/api/dashboard?year=...&month=...` and only reads `commitmentStats`.
3. `src/services/backupService.ts:30` -> calls `/api/dashboard?action=backup` (routed to `handleBackupAction` at `functions/api/dashboard.ts:165-167`, untouched by singleton).
4. `src/services/dashboardService.ts:66-89` -> `getDashboardStats()` / `fetchDashboardMetrics` calls `/api/dashboard` and only reads `stats`.
5. **Unused by `/admin`:** `totalStoreCreditReceivable`, `cashVaultBalance`, `monthlyMutationChart`, `recentPendingLoans` are computed by `functions/api/dashboard.ts:318-392` (causing massive D1 scans over `cash_flow`, `sales`, `store_credit_payments`, `loans`) even though `AdminDashboard.tsx` never reads or renders them! Keeping zero/empty defaults in the JSON response preserves TypeScript interface compatibility (`DashboardOverview` in `src/services/dashboardService.ts:28-43` and unit tests in `src/services/dashboardService.test.ts`).

### Required Columns for `dashboard_metrics` Singleton (`id = 1`)
To serve 100% of `/admin` cards from a **single 1-row `SELECT * FROM dashboard_metrics WHERE id = 1`**:

```sql
CREATE TABLE IF NOT EXISTS dashboard_metrics (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    metrics_date TEXT NOT NULL DEFAULT '',       -- YYYY-MM-DD (Asia/Jakarta) for daily rollover of today_sales_total
    metrics_year INTEGER NOT NULL DEFAULT 0,     -- YYYY for paid_off_loans_count & monthly commitments
    metrics_month INTEGER NOT NULL DEFAULT 0,    -- 1..12 for monthly wajib & loan installment commitments
    active_members_count INTEGER NOT NULL DEFAULT 0,
    today_sales_total INTEGER NOT NULL DEFAULT 0,
    active_loans_count INTEGER NOT NULL DEFAULT 0,
    active_loan_receivable INTEGER NOT NULL DEFAULT 0,
    paid_off_loans_count INTEGER NOT NULL DEFAULT 0,
    critical_stock_count INTEGER NOT NULL DEFAULT 0,
    parked_notes_count INTEGER NOT NULL DEFAULT 0,
    wajib_paid_count INTEGER NOT NULL DEFAULT 0,
    wajib_unpaid_count INTEGER NOT NULL DEFAULT 0,
    loan_installment_paid_count INTEGER NOT NULL DEFAULT 0,
    loan_installment_unpaid_count INTEGER NOT NULL DEFAULT 0,
    savings_pokok_total INTEGER NOT NULL DEFAULT 0,
    savings_wajib_total INTEGER NOT NULL DEFAULT 0,
    savings_belanja_total INTEGER NOT NULL DEFAULT 0,
    savings_lebaran_total INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
INSERT OR IGNORE INTO dashboard_metrics (id) VALUES (1);
```
*(Note: `savingsBreakdown.totalAll` = `savings_pokok_total + savings_wajib_total + savings_belanja_total + savings_lebaran_total`. If `GET /api/dashboard` detects `metrics_date !== today` or `metrics_year !== defaultYear` or `metrics_month !== defaultMonth` or `metrics_date === ''`, it runs `recalculateDashboardMetrics(env.DB)` once to self-heal/rollover; if a caller explicitly requests a non-current historical `(year, month)`, it can either compute commitment stats live or only use singleton when `(year, month)` matches current period.)*

---

## 2. POS Checkout & Sales

### `functions/api/pos/checkout.ts`
- **Handler:** `onRequestPost` (`checkout.ts:102`).
- **Pre-read:** Line `234` already executes:
  `SELECT id, sku, name, buy_price, sell_price, stock, is_active FROM products WHERE id IN (...)`
  *(Note: `min_stock_alert` is NOT currently selected in line 234 — add `min_stock_alert` to this `SELECT` if using `min_stock_alert` threshold, or compare against `5` if using hardcoded `5`.)*
- **D1 Batch Pattern:** Uses single atomic `await env.DB.batch(statements)` (`checkout.ts:727`), NOT `executeChunkedBatch`.
  - Deducts `products.stock` at `checkout.ts:467-470` (`CASE WHEN stock >= ? THEN stock - ? ELSE NULL END`).
  - If `paidDeposit > 0` (Belanja deposit payment), deducts `member_deposits.balance` (`checkout.ts:479`) and inserts `deposit_transactions` withdrawal (`checkout.ts:606`).
  - Inserts `sales` (`checkout.ts:490`) with `sale_status = 'completed'`.
- **Dashboard Metrics Sync Strategy:** **Incremental Delta inside the SAME `env.DB.batch(statements)`!**
  - `today_sales_total`: `+ totalAmount` (if `txDate === today` and `metrics_date === today`; if rollover needed, handle via `CASE WHEN metrics_date = ? THEN today_sales_total + ? ELSE ? END` or call `recalculate` on date mismatch).
  - `critical_stock_count`: compute exact `criticalDelta` in memory from pre-read `product.stock`, `product.is_active`, and `neededQty` (increment by `+1` for each active product crossing from `> threshold` to `<= threshold`).
  - `savings_belanja_total`: if `paidDeposit > 0`, `MAX(0, savings_belanja_total - paidDeposit)` (only when member is active).

### `functions/api/pos/sales/[id].ts`
- **Handler:** `onRequestGet` ONLY (`sales/[id].ts:39-163`).
- **Void/Delete/Edit:** **Not supported.** No mutation hooks needed here.

---

## 3. Parked Notes & POS Settings Cleanup/Reset

### `functions/api/pos/parked-notes.ts`
- **`onRequestGet` (`parked-notes.ts:98-162`):**
  - When `?cleanup_expired=true` (`parked-notes.ts:104,108-144`), queries all expired `parked_notes` (`status = 'parked' AND expires_at < nowIso`), updates their status to `'expired'`, and restores `products.stock = stock + qty` for `stock_reserved` items via `executeChunkedBatch(env.DB, statements)` (`parked-notes.ts:141`). `cleanedCount = expiredRows.length`.
  - **Sync Strategy:** Only when `cleanedCount > 0`, update `dashboard_metrics`: decrement `parked_notes_count` by `cleanedCount` (clamped `>= 0`) and refresh `critical_stock_count` (or `recalculateDashboardMetrics` / lightweight critical-stock + parked-notes count refresh, since multiple items' stocks were restored).
- **`onRequestPost` (`parked-notes.ts:164-391`):**
  - Pre-reads `SELECT id, name, stock FROM products WHERE id IN (...)` when `reserveStock` is true (`parked-notes.ts:228-232`; add `is_active, min_stock_alert` if computing delta).
  - Runs `await env.DB.batch(statements)` (`parked-notes.ts:344`) to deduct `products.stock` and `INSERT INTO parked_notes` (`status = 'parked'`).
  - **Sync Strategy:** **Incremental Delta** in the same `env.DB.batch` (`parked_notes_count = parked_notes_count + 1`, `critical_stock_count = critical_stock_count + criticalDelta`).
- **`onRequestDelete` (`parked-notes.ts:393-499`):**
  - Updates `parked_notes.status` to `'resumed'` or `'cancelled'` (`parked-notes.ts:446-449`) and restores `products.stock` (`parked-notes.ts:458-461`) via `executeChunkedBatch(env.DB, statements)` (`parked-notes.ts:466`). Checks `results[0]?.meta?.changes === 0` (`parked-notes.ts:467`).
  - **Sync Strategy:** After verifying `changes > 0`, decrement `parked_notes_count` by `1` (clamped `>= 0`) and update `critical_stock_count` (delta if pre-read, or 1-query `SELECT COUNT(*)` refresh for `critical_stock_count` when `restoredCount > 0`).

### Extra Discovery: `functions/api/pos/settings.ts`
- **`action === 'cleanup_expired'` (`pos/settings.ts:355-401`):** Updates expired `parked_notes` + `sales` (`sale_status = 'parked'`) and restores `products.stock` via `executeChunkedBatch`. **Sync:** Call `recalculateDashboardMetrics(env.DB)` when `cleanedCount > 0`.
- **`action === 'reset_history'` (`pos/settings.ts:404-480+`):** Deletes `sales`, `purchases`, `purchase_returns`, POS `deposit_transactions` (`payment_method = 'potong_simpanan_belanja'`), and updates `member_deposits.balance`. **Sync:** Call `recalculateDashboardMetrics(env.DB)`.

---

## 4. Products & Stock Mutations

Global search for `INSERT INTO products|UPDATE products|DELETE FROM products` found all mutation points:

| File & Handler | Operation | Batch Pattern | Recommended Sync Strategy |
|---|---|---|---|
| `functions/api/products/index.ts:238-262` (`POST`, `action='bulk_set_stock'`) | Mass `UPDATE products SET stock = ?` | Single `.run()` | **`recalculateDashboardMetrics(env.DB)`** (or targeted `critical_stock_count` recalc) |
| `functions/api/products/index.ts:265-299` (`POST`, `action='delete_all'`) | `DELETE FROM products` | Single `.run()` | **Incremental / direct set:** `critical_stock_count = 0` |
| `functions/api/products/index.ts:303-455` (`POST`, `Array.isArray(body.products)`) | Bulk Excel catalog upsert | `executeChunkedBatch(env.DB, statements, 50)` | **`recalculateDashboardMetrics(env.DB)`** (1x after batch) |
| `functions/api/products/index.ts:571` (`POST`, single create) | Single `INSERT INTO products` | Single `.run()` | **Incremental Delta:** `+1` to `critical_stock_count` if `isActive === 1 && stock <= threshold` |
| `functions/api/products/[id].ts:183` (`PUT`/`PATCH`, single update) | Single `UPDATE products` (already has `existing` row!) | Single `.run()` | **Incremental Delta:** `newIsCritical - oldIsCritical` (`-1`, `0`, or `+1`) |
| `functions/api/products/[id].ts:247,288` (`DELETE`, soft deactivate & hard delete) | `UPDATE is_active = 0` or `DELETE FROM products` (already has `existing` row!) | Single `.run()` | **Incremental Delta:** `-1` if `existing` was active & critical |
| `functions/api/products/mutations.ts:103` (`GET` only) | Read-only stock card / mutations report | N/A | **None (read-only)** |
| `functions/api/products/stock-movements.ts:350-587` (`POST`, `restock`/`purchase`) | Multi-item restock/purchase (`UPDATE products SET stock = stock + ?`) | `executeChunkedBatch(env.DB, statements)` | **Incremental Delta** (already pre-reads `products` at line `395`; add `is_active, min_stock_alert`) OR 1x critical-stock refresh |
| `functions/api/products/stock-movements.ts:628-729` (`POST`, `adjustment`/`opname`/`return`) | Single product stock adjustment (already pre-reads `product` at line `628`) | `env.DB.batch([stockUpdateStmt, insertMovStmt])` | **Incremental Delta** (`newIsCritical - oldIsCritical`) |
| `functions/api/purchase-returns/index.ts:525` (`POST`, create return) | Multi-item stock deduction (`UPDATE products SET stock = stock - ?`) | `env.DB.batch` | **Incremental Delta** or 1x critical-stock refresh after batch |
| `functions/api/purchase-returns/[id]/complete.ts:111` (`POST`, receive replacement) | Multi-item stock restore (`UPDATE products SET stock = stock + ?`) | `env.DB.batch(statements)` (`complete.ts:146`) | **1x critical-stock refresh / `recalculateDashboardMetrics(env.DB)`** after batch |
| `functions/api/stock-opname/index.ts` (`GET` & `POST`) | Only manages `stock_opname_cycles` and `stock_opname_tasks`; **does NOT mutate `products.stock`** | `executeChunkedBatch` | **None** |
| `functions/api/stock-opname/tasks.ts:531` (`POST`/`PATCH`, resolve task) | Single product `UPDATE products SET stock = ?` when `appliedDelta !== 0` (already has `liveStock` and `prod`) | `env.DB.batch` | **Incremental Delta** (`newIsCritical - oldIsCritical`) when `appliedDelta !== 0` |

---

## 5. Loans & Repayments

All loan mutation endpoints verified via global search:

| File & Handler | What It Mutates | Batch Pattern | Recommended Sync Strategy |
|---|---|---|---|
| `functions/api/loans/index.ts:477,731` (`POST`) | Inserts new loan with `status = 'pending'` | Single `.run()` | **None needed for `/admin` singleton** (`pending` loans are not counted in `active_loans_count`, `active_loan_receivable`, `paid_off_loans_count`, or `loan_installment_*`) |
| `functions/api/loans/[id].ts:230` (`DELETE`) | Only deletes `pending`/`draft`/`rejected` loans (`[id].ts:248`) | `env.DB.batch` | **None needed** |
| `functions/api/loans/[id].ts:373,401,409` (`PATCH`/`PUT`) | Updates `status`, `sisa_pinjaman`, `notes` directly | Single `.run()` | **`recalculateDashboardMetrics(env.DB)`** (low-frequency admin edit; can change active count, receivable, paid-off count, schedules) |
| `functions/api/loans/[id]/approve.ts:131,541,588` (`POST`) | Approves `pending` -> `active`, inserts `loan_schedules`, and if top-up/refinance marks old loan `'paid'` & settles its schedules | `executeChunkedBatch(db, statements, 40)` (`approve.ts:672`) | **`recalculateDashboardMetrics(env.DB)`** (handles top-up settlement + new active loan + current-month schedule counts cleanly) |
| `functions/api/loans/[id]/reject.ts:10,48` (`POST`) | `pending` -> `rejected` | Single `.run()` | **None needed** |
| `functions/api/loans/repayments.ts:240` (`POST`: `cancel_payment`, `matrix_bulk_settle`, `bulk_settle`, `pay` single/FIFO) | Mutates `loan_schedules`, `loan_repayments`, `loans` (`sisa_pinjaman`, `status` -> `paid`/`completed`/`active`), and `anggota.membership_status` (`PENDING_RESIGNED` -> `READY_TO_RESIGN` at `repayments.ts:194`) | `executeChunkedBatch(env.DB, statements, 40)` (`repayments.ts:327,581,812,1104,1312`) | **`recalculateDashboardMetrics(env.DB)`** after each action completes (guarantees exact `active_loans_count`, `active_loan_receivable`, `paid_off_loans_count`, and `loan_installment_paid/unpaid_count`) |
| `functions/api/loans/import.ts:95,335,538` (`POST`) | Bulk deletes/replaces & imports `loans`, `loan_schedules`, `loan_repayments` | `executeChunkedBatch(db, ..., 60)` | **`recalculateDashboardMetrics(env.DB)`** (1x after batch) |
| `functions/api/loans/revert-pending.ts:19,63` (`POST`) | Bulk reverts all non-pending/draft/rejected loans back to `pending` & deletes schedules/repayments | `env.DB.batch` (`revert-pending.ts:63`) | **`recalculateDashboardMetrics(env.DB)`** (1x after batch) |
| `functions/api/audit-orphan/sync.ts:260,563` (`POST`) | Orphan repair: deletes orphan `loans`/`deposit_transactions` or inserts `loan_repayments` | Batch | **`recalculateDashboardMetrics(env.DB)`** (1x after sync) |

---

## 6. Deposits, Members, Settlements & System Reset

All deposit & member mutation endpoints verified via global search:

| File & Handler | What It Mutates | Batch Pattern | Recommended Sync Strategy |
|---|---|---|---|
| `functions/api/deposits/index.ts:4` (`GET` only) | Read-only | N/A | **None (read-only)** |
| `functions/api/deposits/transactions.ts:212` (`POST`: withdrawal & single/bulk deposit) & `:671` (`DELETE`) | Mutates `deposit_transactions` and `member_deposits.balance`; affects `savings_*_total` and `wajib_paid_count`/`wajib_unpaid_count` | `env.DB.batch` (`:287`), `executeChunkedBatch(..., 40)` (`:612,:844`) | **`recalculateDashboardMetrics(env.DB)`** (1x after batch; handles multi-entry deposits, overwrites, and deletes cleanly) |
| `functions/api/deposits/import.ts:907-918,1092-1095` (`POST`) | Bulk import/overwrite of `member_deposits` & `deposit_transactions` | `executeChunkedBatch(..., 60)` | **`recalculateDashboardMetrics(env.DB)`** (1x after batch) |
| `functions/api/deposits/lebaran-cycles/execute.ts:23,180,188,244` (`POST`) | Bulk lebaran cycle disbursement (`deposit_transactions` + `member_deposits.balance`) | `env.DB.batch` + `executeChunkedBatch(..., 40)` | **`recalculateDashboardMetrics(env.DB)`** (1x after batch) |
| `functions/api/deposits/lebaran-cycles/replay.ts:50,64,209,276` (`POST`) | Replays lebaran cycle (`DELETE`/`INSERT deposit_transactions`, `UPDATE member_deposits.balance`) | Batch | **`recalculateDashboardMetrics(env.DB)`** (1x after batch) |
| `functions/api/members/index.ts:157,227` (`POST`) | Inserts new `anggota` (affects `active_members_count` & `wajib_unpaid_count` when `status='aktif' AND membership_status='ACTIVE'`) | Single `.run()` | **Incremental Delta** (`+1` `active_members_count`, `+1` `wajib_unpaid_count` if active) or `recalculateDashboardMetrics` |
| `functions/api/members/[id].ts:235,258,262` (`PUT`/`PATCH`) & `:266,282` (`DELETE`) | Updates `status`/`membership_status` or deletes `anggota` (affects active member count, wajib unpaid, active loans, and active member savings totals!) | Single `.run()` | **`recalculateDashboardMetrics(env.DB)`** when `status`/`membership_status` changed or member deleted |
| `functions/api/members/batch.ts:10` (`POST`: `update_satker`, `update_salary`, `update_lebaran_rate`, `import_members`) | Only `import_members` (`batch.ts:345-479`) inserts/updates `anggota.status` & `membership_status` | `executeChunkedBatch(..., 60)` | **`recalculateDashboardMetrics(env.DB)`** ONLY on `action === 'import_members'` |
| `functions/api/members/migrate.ts:226` (`POST`) | Bulk migrates `anggota`, `member_deposits`, `deposit_transactions`, `loans`, `loan_schedules`, `loan_repayments` | `executeChunkedBatch` | **`recalculateDashboardMetrics(env.DB)`** (1x at end) |
| `functions/api/settlements/process.ts:333,431,465,491,502` (`POST`) | Member clearance: updates `anggota` (`PENDING_RESIGNED`/`RESIGNED`, `status='nonaktif'`), pays off `loans` (`status='completed'`), `loan_schedules`, `loan_repayments` | `env.DB.batch` / `executeChunkedBatch(..., 40)` (`process.ts:564-565`) | **`recalculateDashboardMetrics(env.DB)`** (1x after batch) |
| `functions/api/system/reset.ts:131,150,231` (`POST`: `reset_transactional`, `reset_all_members`) | Wipes transactional tables or all members + resets `anggota` statuses | `env.DB.batch` (`reset.ts:196,303`) | **`recalculateDashboardMetrics(env.DB)`** (1x after batch; also ensures `dashboard_metrics` is NOT in delete order or is immediately repopulated) |
| **Extra Secondary Endpoints** | | | |
| `functions/api/cash-flow/index.ts:335,519,744,747` (`POST`) | Inserts/deletes `deposit_transactions` & updates `member_deposits` on certain cash-flow actions | Batch | **`recalculateDashboardMetrics(env.DB)`** when deposit mutations occur |
| `functions/api/reports/shopping-savings-ledger.ts:643,763,794` (`POST`) | Inserts `deposit_transactions` & updates `member_deposits` | Batch | **`recalculateDashboardMetrics(env.DB)`** after mutation |
| `functions/api/year-end/index.ts:2221,2008-2045,2376-2407` (`POST`) | SHU credit-to-savings inserts `member_deposits` & `deposit_transactions` | Batch | **`recalculateDashboardMetrics(env.DB)`** after year-end execution |

---

## 7. Frontend `/admin` & `cartStore.ts` Findings

1. **`src/lib/cartStore.ts:18-105` (`useCart`):**
   - Purely local React `useState` (`items`, `parkedTransactions`).
   - **Zero API calls** on mount or state change (does NOT fetch `/api/pos/parked-notes`).
2. **Bug in `src/pages/admin/AdminDashboard.tsx:9,32,224`:**
   - `AdminDashboard.tsx:32` calls `const { parkedTransactions } = useCart();` and line `224` renders `{parkedTransactions.length}`, which is **always `0`** because `useCart()` creates an isolated local state per component instance!
   - Meanwhile, `functions/api/dashboard.ts:662` already returns `stats.transaksiTersimpan` (from `parked_notes`), and `AdminDashboard.tsx:47` already stores it in `stats.transaksiTersimpan`!
   - **Fix for Phase 108:** Remove unused `useCart` import (`AdminDashboard.tsx:9,32`) and render `{stats?.transaksiTersimpan ?? 0}` at `AdminDashboard.tsx:224`.

---

## 8. Unknowns / Decisions for Planner
- **Critical stock threshold rule:** Confirm whether `dashboard_metrics.critical_stock_count` should preserve the existing `dashboard.ts:244` rule (`is_active = 1 AND stock <= 5`) or align with `products/index.ts:98` (`is_active = 1 AND stock <= min_stock_alert`). Both are trivial to implement, but the same rule must be used in `recalculateDashboardMetrics` and incremental delta helpers.
- **Paid-off loan status list:** `dashboard.ts:458` currently filters `LOWER(l.status) IN ('completed', 'paid_off')`, whereas `loans/import.ts:419` and `loans/[id]/approve.ts:542` set `'paid'`. Planner should decide whether to keep `('completed', 'paid_off')` for 100% parity with existing `/api/dashboard` or include `'paid'`.
