# Phase 110 Research: Tabel Agregat Bulanan (`fiscal_monthly_summaries`) + Cascade Recalculate & Pilihan Bulan Tahun Fiskal di `/admin/laporan-keuangan`

**Date:** 2026-12-11
**Mode:** Research (Level 2)
**Scope:** Schema & Migrations, `functions/api/reports/financial.ts`, `functions/lib/` helpers, All Financial Mutation Endpoints, and Frontend `/admin/laporan-keuangan`.

---

## 1. Database Schema, Migrations & Indexes

### 1.1 Migration Sequence
Latest migration confirmed in `migrations/`:
- `migrations/0011_dashboard_metrics.sql` (Phase 108 — singleton `dashboard_metrics`)
- **Next migration:** `migrations/0012_fiscal_monthly_summaries.sql`

### 1.2 Relevant Table Schemas

| Table | Source Migration | Key Columns for Financial Reporting |
|---|---|---|
| `cash_flow` | `migrations/0003_pos_cashflow_closing.sql:361-371` | `id`, `direction ('in'\|'out')`, `amount INTEGER`, `category TEXT`, `reference_id TEXT`, `description TEXT`, `transaction_date TEXT` (`YYYY-MM-DD`), `created_at TEXT` |
| `sales` | `migrations/0003_pos_cashflow_closing.sql:234-256` | `id`, `sale_number`, `member_id`, `subtotal`, `discount`, `total_amount`, `paid_cash`, `paid_deposit`, `paid_credit`, `payment_scheme`, `sale_status ('completed'\|'parked'\|'cancelled'\|'paid'\|'unpaid')`, `transaction_date TEXT`, `period_year`, `period_month`, `created_at` |
| `sale_items` | `migrations/0003_pos_cashflow_closing.sql:263-273` | `id`, `sale_id`, `product_id`, `product_name`, `qty`, `price`, `buy_price`, `subtotal` |
| `member_deposits` | `migrations/0002_members_savings_loans.sql:101-109` + `migrations/0004_member_deposits_balance.sql:3` | `id`, `member_id`, `deposit_type_id`, `balance INTEGER NOT NULL DEFAULT 0`, `is_terminated`, `created_at` |
| `deposit_transactions` | `migrations/0002_members_savings_loans.sql:114-131` | `id`, `member_deposit_id`, `amount`, `transaction_type ('deposit'\|'withdrawal'\|'termination')`, `for_month`, `for_year`, `period_month`, `period_year`, `transaction_date TEXT`, `reference_id`, `created_at` |
| `loans` | `migrations/0002_members_savings_loans.sql:159-201` | `id`, `loan_number`, `member_id`, `refinanced_loan_id`, `topup_settlement_amount`, `amount`, `principal_amount`, `cost_price`, `markup_amount`, `sisa_pinjaman`, `status`, `start_date`, `transaction_date`, `disbursed_at`, `approved_at`, `notes`, `created_at` |
| `loan_repayments` | `migrations/0002_members_savings_loans.sql:225-241` | `id`, `loan_id`, `schedule_id`, `amount_paid`, `principal_portion`, `margin_portion`, `period_year`, `period_month`, `transaction_date`, `payment_date`, `payment_method`, `receipt_number`, `notes`, `created_at` |
| `purchases` | `migrations/0003_pos_cashflow_closing.sql:50-62` | `id`, `invoice_number`, `supplier_id`, `purchase_date TEXT`, `total_amount`, `payment_status ('paid'\|'unpaid'\|'partial')`, `created_at` |
| `purchase_returns` | `migrations/0003_pos_cashflow_closing.sql:81-98` | `id`, `return_number`, `return_date`, `claim_status`, `total_amount`, `replacement_received_at`, `created_at` |
| `store_credit_payments` | `migrations/0003_pos_cashflow_closing.sql:339-353` | `id`, `sale_id`, `member_id`, `amount`, `payment_date`, `transaction_date`, `period_year`, `period_month`, `created_at` |
| `failed_debits` & `failed_debit_transactions` | `migrations/0003_pos_cashflow_closing.sql:377-415` | `failed_debits(id, total_principal, total_paid, remaining_balance, transaction_date)` & `failed_debit_transactions(failed_debit_id, tx_type, amount, tx_date, transaction_date)` |
| `stock_opname_adjustments` | `migrations/0003_pos_cashflow_closing.sql:182-194` | `id`, `task_id`, `product_id`, `reference_no`, `qty_in`, `qty_out`, `unit_cost`, `total_value`, `created_at` |
| `monthly_closings` | `migrations/0003_pos_cashflow_closing.sql:441-486` | Official RAT/monthly archive table with `UNIQUE (fiscal_year, period_month)`, `cutoff_date`, `opening_cash_balance`, `monthly_cash_in`, `monthly_cash_out`, `closing_cash_balance`, full balance sheet & monthly/YTD SHU columns. **NOTE:** This is the *manual/approved* monthly archive, separate from the auto-maintained `fiscal_monthly_summaries` aggregate table! |
| `fiscal_year_closings` | `migrations/0003_pos_cashflow_closing.sql:576-606` + `0005:22-37` | `fiscal_year UNIQUE`, `closing_date`, `opening_next_year_date`, `closing_cash_balance`, `post_shu_cash_balance`, `status ('CLOSED')`, SHU distribution fields. |
| `prior_year_adjustments` | `migrations/0005_year_end_schema_alignment.sql:42-60` | `closed_fiscal_year`, `effective_year`, `effective_date`, `adjustment_target`, `direction`, `amount`, `cash_flow_id`, `deposit_transaction_id`. |
| `system_settings` | `migrations/0006_remaining_tables_and_views.sql:9-13` | Key-value table `(key TEXT PRIMARY KEY, value TEXT, updated_at TEXT)`. No separate `fiscal_years` table exists; active fiscal year is derived from `endDate`/WIB year or `fiscal_year_closings`. |

### 1.3 Existing Indexes (Migrations `0002`, `0003`, `0009`, `0010`)
- `cash_flow`: `idx_cash_flow_transaction_date (transaction_date)` (`0003:373`), `idx_cash_flow_category (category)` (`0003:374`), `idx_cash_flow_reference_id (reference_id)` (`0010:6`). Note: `idx_cash_flow_direction` was dropped in `0010:13`.
- `sales`: `idx_sales_transaction_date (transaction_date)` (`0003:258`), `idx_sales_period_ym (period_year, period_month)` (`0003:259`), `idx_sales_member_id`, `idx_sales_shift_id`, `idx_sales_created_at (created_at)` (`0009:4`).
- `deposit_transactions`: `idx_deposit_tx_member_date`, `idx_deposit_tx_period`, `idx_deposit_tx_for_period`, `idx_deposit_tx_reference_no` (`0002:133-140`), `idx_deposit_tx_transaction_date (transaction_date)` (`0010:7`), `idx_deposit_tx_reference_id (reference_id)` (`0010:8`).
- `loans`: `idx_loans_member_status`, `idx_loans_transaction_date (transaction_date)`, `idx_loans_loan_type_id` (`0002:203-205`).
- `loan_repayments`: `idx_loan_repayments_loan_period`, `idx_loan_repayments_tx_date (transaction_date)`, `idx_loan_repayments_receipt_number` (`0002:243-248`).
- `purchases`: `idx_purchases_invoice_number`, `idx_purchases_purchase_date (purchase_date DESC)`, `idx_purchases_supplier_id` (`0003:64-66`).
- `store_credit_payments`: `idx_store_credit_payments_sale`, `idx_store_credit_payments_tx_date (transaction_date)` (`0003:355-356`), `idx_store_credit_payments_member_id (member_id)` (`0010:9`).

**D1 Index Note for `fiscal_monthly_summaries`:** Use composite `PRIMARY KEY (fiscal_year, period_month)` (or `id TEXT PRIMARY KEY` + `UNIQUE(fiscal_year, period_month)` — better yet, composite `PRIMARY KEY (fiscal_year, period_month)` with **no extra secondary indexes** since table has at most ~12-60 rows per few years, minimizing index write amplification!).

---

## 2. Current `functions/api/reports/financial.ts` Analysis

File: `functions/api/reports/financial.ts` (1,828 lines). Currently exports **only `onRequestGet`**.

### 2.1 Query Parameters (`lines 756-771`)
- `startDate` (or `start_date`), default: `${todayWib.slice(0, 7)}-01`
- `endDate` (or `end_date`), default: `todayWib`
- `unit`, default: `'all'`
- Validation: both must be valid `YYYY-MM-DD` and `startDate <= endDate`.

### 2.2 Response JSON Structure (`lines 1777-1827`)
Top-level keys:
- `startDate`, `endDate`, `unit`
- `openingBalance`, `prePeriodOpeningBalance`, `openingBalanceSource` (`'monthly_closing' | 'live_scan'`), `openingBalanceArchive` (`{ fiscalYear, periodMonth, cutoffDate } | null`)
- `totalCashIn`, `totalCashOut`, `inflowTotal`, `outflowTotal`, `netCashflow`, `closingBalance`
- `cashFlow`: `{ openingBalance, prePeriodOpeningBalance, openingBalanceSource, openingBalanceArchive, inflowTotal, outflowTotal, netCashflow, closingBalance, transactions: CashFlowItem[] }`
- `shu`: `{ grossSales, cogs, grossProfit, goodsFinancingMargin, opnameShrinkageLoss, opnameSurplusGain, opnameNetImpact, opex, estimatedShu, marginPercentage, marginPerKategori, shuReferenceRows }`
- `loanReceivableSummary`: `{ totalLoanReceivable, activeBorrowersCount, activeLoanCount }`
- `memberSavingsSummary`: `{ totalMemberSavings, totalDepositsIn, totalWithdrawalsOut }`
- `inventoryAssetSummary`: `{ totalInventoryAssetValue, activeSkuCount, totalStockUnits }`
- `storeCreditSummary`: `{ totalOutstandingReceivable, activeDebtorsCount, totalCreditSales, totalRepaid }`
- `unpaidSupplierDebt`, `totalFailedDebitReceivable`
- `balanceSheet`: `{ netCashBalance, totalLoanReceivable, totalStoreCreditReceivable, totalFailedDebitReceivable, totalInventoryAssetValue, totalCurrentAssets, totalAssets, totalMemberSavings, unpaidSupplierDebt, totalLiabilities, currentPeriodNetShu, initialCapitalAndReserves, totalEquity, totalPassiva, isBalanced, netAssetVsSavingsDiff }`
- `closedFiscalYear`: `fiscal_year_closings` row for `endYearNum` (or `null`)

### 2.3 Current Computation Logic & Performance Bottlenecks
1. **Opening Balance (`lines 774-796`, `1120-1215`)**:
   - If `startDate` ends with `-01`, checks `monthly_closings` for `M-1` (`prevYear, prevMonth`). If found, skips `priorCfRes` & `priorSalesRes` and uses `closing_cash_balance` (`openingBalanceSource = 'monthly_closing'`).
   - Otherwise, **full-scans ALL historical `cash_flow` (`< startDate`) and `sales` (`< startDate`)** (`lines 821-840`), applies `deduplicateClearanceRows`, avoids double-counting POS cash sales already in `cash_flow` (`isPosCashSaleCategory`), and computes `prePeriodOpeningBalance`.
   - **Important nuance (`lines 1171-1175`, `1215`)**: Any `cash_flow` row on `effYmd === startDate` with `isOpeningCashFlowCategory(cat)` (`SALDO_AWAL*`) is folded into `openingBalance` (`prePeriodOpeningBalance + periodStartOpeningDelta`) and shown as `isOpeningRow: true` with `kas_masuk: 0, kas_keluar: 0` so it doesn't inflate `inflowTotal`.
   - **How `fiscal_monthly_summaries` helps:** When `startDate` is `YYYY-MM-01`, we can read `M-1` from `fiscal_monthly_summaries` (or `monthly_closings` if closed) in **1 row read** instead of scanning all prior `cash_flow` & `sales`! For mid-month `startDate` (e.g. "Hari Ini" `2026-04-15`), we can read `M-1` closing balance from `fiscal_monthly_summaries` and only scan `YYYY-MM-01` through `startDate - 1` (at most 30 days instead of all history!).
2. **Period Transactions & Top-Up Grouping (`lines 841-910`, `1158-1259`)**:
   - Reads `cash_flow` & `sales` in `BETWEEN startDate AND endDate`, plus `loans` (for top-up relations `extractTopupRelationsFromLoans`), runs `deduplicateClearanceRows`, synthesizes missing POS cash rows, runs `consolidateTopupRows`, sorts chronologically, computes running `saldo_berjalan`.
   - Note: Debet/Kredit journal pairs are mapped client-side in `src/pages/admin/laporan-keuangan/index.tsx` (using `journalAccountMapper`).
3. **SHU (`lines 1261-1569`)**:
   - `grossSales`: sum of `sales.total_amount` in period.
   - `cogs`: sum of `sale_items.qty * (item_buy_price || master_buy_price)` in period.
   - `goodsFinancingMargin`: iterates `allRepaymentsRes` (currently **full-scans ALL `loan_repayments`**, `lines 942-966`!), runs `filterRedundantLegacyRepayments`, resolves effective date via `period_year`/`period_month` (except kliring/topup) or `transaction_date`/`payment_date`, filters `startDate..endDate`, and computes proportional `marginPortion`.
   - `opnameNetImpact`: `opnameSurplusGain - opnameShrinkageLoss` from `stock_opname_adjustments` in period.
   - `opex`: sum of `cash_flow` where `direction = 'out'` and `LOWER(category) = 'beban_operasional'` in period.
   - `estimatedShu = (grossSales - cogs) + goodsFinancingMargin + opnameNetImpact - opex`.
4. **Neraca As-Of `endDate` (`lines 1571-1775`)**:
   - Currently full-scans `loans`, `loan_repayments`, `deposit_transactions`, `member_deposits`, `products`, `sales (paid_credit > 0)`, `store_credit_payments`, `purchases`, `failed_debit_transactions`, `failed_debits` **on every single GET request**!
   - `totalCurrentAssets = closingBalance + totalLoanReceivable + totalStoreCreditReceivable + totalFailedDebitReceivable + totalInventoryAssetValue`.
   - `totalLiabilities = totalMemberSavings + unpaidSupplierDebt`.
   - `initialCapitalAndReserves = totalCurrentAssets - totalLiabilities - estimatedShu` (balancing equity plug, so `totalCurrentAssets === totalPassiva` is always `isBalanced: true`).
5. **Cloudflare Pages Functions Routing**:
   - `functions/api/reports/financial.ts` handles `GET /api/reports/financial`.
   - For `POST /api/reports/financial/recalculate` (and/or `GET /api/reports/financial/monthly-summaries`), Cloudflare Pages Functions **requires** creating files under `functions/api/reports/financial/` — specifically `functions/api/reports/financial/recalculate.ts` (and optionally `functions/api/reports/financial/summaries.ts`, or returning `monthlySummaries` inside `GET /api/reports/financial`). Having both `functions/api/reports/financial.ts` AND `functions/api/reports/financial/recalculate.ts` is completely valid in Cloudflare Pages Functions (just like `functions/api/reports/retail.ts` coexists with `functions/api/reports/retail/import-sales.ts`!).

---

## 3. Existing `functions/lib/` Helpers

Files in `functions/lib/`:
- `d1Helpers.ts`:
  - `executeChunkedBatch(db, statements, chunkSize = 40)` (`lines 6-25`)
  - `getEffectivePeriodDateIso(periodYear, periodMonth)` (`lines 31-43`) — returns last day of month `YYYY-MM-DD`
  - `getTodayJakartaIso(now)` (`lines 48-68`) — WIB `YYYY-MM-DD`
  - `toIntRupiah(value, fallback = 0)` (`lines 73-88`)
  - `parseJsonBody(request)` (`lines 100-110`)
- `dashboardMetrics.ts` (Phase 108 pattern):
  - Exports `getTodayWib`, `getCurrentPeriodWib`, `getCurrentYearWib`.
  - Pattern: **Hot-path incremental statement builder** (`buildPosSaleMetricUpdate` included inside `env.DB.batch([...])` for POS checkout & retail import) + **non-blocking safe full-recalculate helper** (`safeRecalculateDashboardMetrics(db)` wrapped in `try/catch` so metric failures never break business mutations) + **explicit admin recalculate endpoint** (`POST /api/admin/dashboard-summary`).
  - **Ideal pattern for Phase 110 (`functions/lib/fiscalMonthlySummaries.ts`)**:
    - `markFiscalMonthsDirty(db, fromYear, fromMonth)` / `buildMarkFiscalMonthsDirtyStmt(db, ymd)` — lightweight 1-statement `UPDATE fiscal_monthly_summaries SET is_dirty = 1 WHERE (fiscal_year > ? OR (fiscal_year = ? AND period_month >= ?))` (or `UPSERT` if month doesn't exist yet) that can be appended to `db.batch()` OR called via `safeCascadeRecalculateFromDate(db, minDateYmd)`!
    - **Even better (hybrid cascade + dirty-flag safety):**
      - For bulk/low-frequency or single mutations: `safeSyncFiscalMonthlySummary(db, affectedDateYmd)` either cascades immediately (if `<= 12` months from `affectedMonth` to current/max month, computing only affected months in 1 pass) OR marks dirty (`is_dirty = 1`) and lets `GET /api/reports/financial` lazily recalculate only dirty months before serving!
      - Note on D1 efficiency: Marking dirty on hot write paths (`UPDATE fiscal_monthly_summaries SET is_dirty = 1 WHERE ...`, costing 1-12 row writes) + lazy cascade recalculate on read (or explicit `POST /api/reports/financial/recalculate`) guarantees **zero write-path latency regression** on POS checkout / bulk imports while keeping `fiscal_monthly_summaries` 100% consistent! If synchronous cascade is desired for immediate consistency, `recalculateFiscalMonthlySummaries(db, { fromYear, fromMonth })` can be called directly in `POST /api/reports/financial/recalculate` and lazily on `GET` whenever `is_dirty = 1` or missing rows exist.

---

## 4. All Mutation Endpoints in `functions/api/`

Complete inventory of **32 endpoint files** that mutate financial tables (verified via regex scan across `functions/api/`):

| # | File Path | HTTP Handlers | Uses `batch` | Tables Mutated | Date Variable(s) / Column |
|---|---|---|---|---|---|
| 1 | `functions/api/pos/checkout.ts` | `POST` | Yes | `cash_flow`, `sales`, `sale_items`, `deposit_transactions`, `member_deposits` | `txDateWib` / `transactionDate` |
| 2 | `functions/api/reports/retail/import-sales.ts` | `POST` | Yes | `cash_flow`, `sales`, `sale_items` | `txDateWib` (bulk: track `minDate`) |
| 3 | `functions/api/cash-flow/index.ts` | `POST` | Yes | `cash_flow`, `sales`, `sale_items`, `deposit_transactions`, `member_deposits`, `store_credit_payments` | `transactionDate` / `txDate` |
| 4 | `functions/api/cash-flow/[id].ts` | `PUT`, `PATCH`, `DELETE` | No | `cash_flow` | `transactionDate` (old & new!) |
| 5 | `functions/api/cash-flow/audit.ts` | `POST` | Yes | `cash_flow` | `transactionDate` (bulk: track `minDate`) |
| 6 | `functions/api/deposits/transactions.ts` | `POST`, `DELETE` | Yes | `cash_flow`, `deposit_transactions`, `member_deposits` | `transactionDate`, `forYear`/`forMonth` |
| 7 | `functions/api/deposits/import.ts` | `POST` | Yes | `cash_flow`, `deposit_transactions`, `member_deposits` | `effectiveDate` / `transactionDate` (bulk: `minDate`) |
| 8 | `functions/api/deposits/lebaran-cycles/execute.ts` | `POST` | Yes | `cash_flow`, `deposit_transactions`, `member_deposits` | cycle `disbursement_date` |
| 9 | `functions/api/deposits/lebaran-cycles/replay.ts` | `POST` | Yes | `deposit_transactions`, `member_deposits` | cycle `disbursement_date` |
| 10 | `functions/api/reports/shopping-savings-ledger.ts` | `POST` | Yes | `deposit_transactions`, `member_deposits` | `txDate`, `forYear`/`forMonth` |
| 11 | `functions/api/loans/index.ts` | `POST` | No | `loans` (pending only — doesn't affect Neraca until approved) | `transactionDate` |
| 12 | `functions/api/loans/[id].ts` | `PUT`, `PATCH`, `DELETE` | Yes | `cash_flow`, `loans`, `loan_repayments` | loan `transaction_date` |
| 13 | `functions/api/loans/[id]/approve.ts` | `POST` | Yes | `cash_flow`, `loans`, `loan_repayments` | `effectiveDate` |
| 14 | `functions/api/loans/[id]/reject.ts` | `POST` | No | `loans` (pending -> rejected) | N/A |
| 15 | `functions/api/loans/repayments.ts` | `POST` | Yes | `cash_flow`, `loans`, `loan_repayments` | `effectiveDate` / `txDate` / `periodYear` |
| 16 | `functions/api/loans/revert-pending.ts` | `POST` | Yes | `cash_flow`, `loans`, `loan_repayments` | loan `transaction_date` |
| 17 | `functions/api/loans/import.ts` | `POST` | Yes | `cash_flow`, `loans`, `loan_repayments` | `effectiveDate` (bulk: `minDate`) |
| 18 | `functions/api/store-credit/payments.ts` | `POST` | Yes | `cash_flow`, `store_credit_payments` | `transaction_date` / `periodYear` |
| 19 | `functions/api/failed-debits/index.ts` | `POST`, `DELETE` | Yes | `cash_flow`, `failed_debits`, `failed_debit_transactions` | `transactionDate` / `txDate` |
| 20 | `functions/api/failed-debits/payments.ts` | `POST` | Yes | `cash_flow`, `failed_debits`, `failed_debit_transactions` | `paymentDate` / `transactionDate` |
| 21 | `functions/api/products/stock-movements.ts` | `POST` | Yes | `cash_flow`, `purchases` | `txDate` / `purchase_date` |
| 22 | `functions/api/purchase-returns/index.ts` | `POST` | Yes | `purchase_returns` (stock/inventory impact) | `return_date` |
| 23 | `functions/api/purchase-returns/[id].ts` | `PUT`, `PATCH` | No | `purchase_returns` | `return_date` |
| 24 | `functions/api/purchase-returns/[id]/complete.ts` | `POST` | Yes | `purchase_returns` | `txDate` |
| 25 | `functions/api/stock-opname/tasks.ts` | `POST` | Yes | `stock_opname_adjustments` | `created_at` (today WIB) |
| 26 | `functions/api/settlements/process.ts` | `POST` | Yes | `cash_flow`, `loans`, `loan_repayments` | `periodYear` / today WIB |
| 27 | `functions/api/members/migrate.ts` | `POST` | Yes | `cash_flow`, `deposit_transactions`, `member_deposits`, `loans`, `loan_repayments` | `startDate` (cut-off date) |
| 28 | `functions/api/audit-orphan/sync.ts` | `POST` | Yes | `cash_flow`, `deposit_transactions`, `member_deposits`, `loans`, `loan_repayments` | `periodYear` / earliest synced date |
| 29 | `functions/api/monthly-closing/save.ts` | `POST` | Yes | `monthly_closings` | `fiscalYear`, `periodMonth` |
| 30 | `functions/api/year-end/index.ts` | `POST` | Yes | `cash_flow`, `deposit_transactions`, `member_deposits`, `store_credit_payments`, `fiscal_year_closings`, `prior_year_adjustments` | `closingDate` / `effectiveDate` / `txDate` |
| 31 | `functions/api/pos/settings.ts` | `POST`, `PUT`, `PATCH` | Yes | Reset/maintenance actions touching `sales`, `purchases`, `deposit_transactions`, etc. | Full invalidate / recalculate |
| 32 | `functions/api/system/reset.ts` | `POST` | Yes | `cash_flow`, `loans` (full financial reset) | Truncate/delete `fiscal_monthly_summaries` |

*(Note: `products/index.ts` and `products/[id].ts` also modify product `stock`/`buy_price`, which affects live inventory valuation in Balance Sheet, though inventory valuation is always live as-of today anyway.)*

---

## 5. Frontend `/admin/laporan-keuangan` Analysis

Files:
- `src/pages/admin/laporan-keuangan/index.tsx` (4,248 lines — contains service layer, Excel/PDF exporters, and UI in a single file)
- `src/pages/admin/laporan-keuangan/index.test.tsx` (4,200+ lines — extensive unit & SSR UI tests)

### 5.1 Service Layer & Types (`index.tsx:856-960`)
- `FinancialReportApiResponse` (`lines 858-889`) matches `GET /api/reports/financial` response.
- `fetchFinancialReport(startDate, endDate, unit)` (`lines 891-902`) calls `/api/reports/financial?startDate=...&endDate=...&unit=...`.
- `openingBalanceSource` is currently typed `'monthly_closing' | 'live_scan'` (`line 864`) — if we add `'fiscal_summary'` (or keep `'monthly_closing'` when archived and add `'fiscal_summary'` for auto-aggregated months), we must preserve existing tests expecting `'monthly_closing'` and `'live_scan'`.

### 5.2 State & Fiscal Year Determination (`index.tsx:1488-1506`, `1672-1722`)
- `defaultStartDate = initialStartDate || startOfMonth`, `defaultEndDate = initialEndDate || todayStr`.
- `filteredFiscalYear = Number(String(endDate || startDate || '2026').slice(0, 4)) || new Date().getFullYear()` (`lines 1505-1506`).
- `fetchData` (`lines 1673-1720`) runs on `[startDate, endDate, unit, filteredFiscalYear]` change, calling `fetchFinancialReport` and `getFiscalYearClosing(filteredFiscalYear)` in parallel.

### 5.3 Quick Filter Buttons (`index.tsx:2058-2069`, `2297-2308`)
- Handler `applyPreset` (`lines 2059-2069`):
  - `'today'`: `setStartDate(todayStr); setEndDate(todayStr);`
  - `'thisMonth'`: `setStartDate(YYYY-MM-01); setEndDate(todayStr);`
  - `'year2026'`: **Hardcoded** `setStartDate('2026-01-01'); setEndDate('2026-12-31');`!
- JSX (`lines 2298-2308`):
  ```tsx
  {[['today', 'Hari Ini'], ['thisMonth', 'Bulan Ini'], ['year2026', 'Tahun 2026']].map(([p, l]) => (
    <button key={p} onClick={() => applyPreset(p as any)} ...>{l}</button>
  ))}
  ```
- **Phase 110 Target UI Change**:
  - Replace `'Bulan Ini'` button with a **Fiscal Month Picker** (dropdown/popover or compact select for `Januari .. Desember` of `filteredFiscalYear` — with quick indicator of available/cached months from `fiscal_monthly_summaries` and active selected month highlight). Selecting month `M` sets `startDate = YYYY-MM-01` and `endDate = YYYY-MM-{lastDay}` (or `todayStr` if current month, or full month end date).
  - Also replace hardcoded `'Tahun 2026'` with dynamic `Tahun {filteredFiscalYear}` (`${filteredFiscalYear}-01-01` to `${filteredFiscalYear}-12-31`).
  - Optionally add a compact "Hitung Ulang Ringkasan" (Recalculate) button for admin if needed, or trigger via `POST /api/reports/financial/recalculate`.

### 5.4 "Saldo Kas Bersih Brankas" Card (`index.tsx:2435-2476`)
- Line 2459: `Saldo awal s/d {formattedStartDate}: {formatRp(openingCashBalance)}` (`data-testid="vault-opening-balance-subtext"`).
- Lines 2461-2470: Renders `data-testid="vault-archive-sync-badge"` (`Tersinkron Arsip {Month} {Year}`) when `cashFlowData?.openingBalanceSource === 'monthly_closing' && cashFlowData?.openingBalanceArchive`.
- Note: Existing tests at `index.test.tsx:2060`, `3823-4056` assert exact behavior of `vault-opening-balance-subtext`, `vault-archive-sync-badge`, and `openingBalanceSource === 'monthly_closing'` vs `'live_scan'`. Keep backward compatibility!

---

## 6. Key Architectural Gotchas & Recommendations

1. **D1 Efficiency (Cloudflare D1 Row Reads & Writes)**:
   - Never run a full-history cascade recalculate synchronously inside hot paths like `POST /api/pos/checkout` (which must stay fast and within single `db.batch()`).
   - **Recommended Architecture — Dirty-Flag + Cascade Recalculate**:
     - `fiscal_monthly_summaries` has column `is_dirty INTEGER NOT NULL DEFAULT 1` + `updated_at TEXT`.
     - Every mutation endpoint calls a tiny, 1-query `markFiscalSummariesDirtyFromDate(db, ymd)` (or includes `buildMarkFiscalSummariesDirtyStmt(db, ymd)` inside its `db.batch()`). Cost: **at most 1-12 row writes**!
     - On `GET /api/reports/financial`, if any `fiscal_monthly_summaries` row up to `endDate`'s month is missing or `is_dirty = 1`, `ensureFiscalMonthlySummariesFresh(db, targetYear, targetMonth)` runs the cascade recalculate from the earliest dirty month up to `targetYear-targetMonth` and saves the updated summary rows (`is_dirty = 0`).
     - `POST /api/reports/financial/recalculate` (Admin only) forces a full or from-date cascade recalculate and returns the refreshed summary rows.
2. **Coexistence with `monthly_closings`**:
   - `monthly_closings` is the *officially approved* archive (with minutes/notes). If `monthly_closings` exists for `M-1`, `openingBalanceSource` stays `'monthly_closing'` so existing badge & tests remain 100% intact.
   - If `monthly_closings` does NOT exist for `M-1`, `GET /api/reports/financial` uses `fiscal_monthly_summaries` for `M-1` (`opening_cash_balance` / `closing_cash_balance`) — avoiding the full-history scan of `cash_flow` and `sales`!
3. **Full-Month Fast Path**:
   - When the user picks a month in the Fiscal Month Picker (`startDate = YYYY-MM-01` and `endDate = YYYY-MM-{lastDay}`), `GET /api/reports/financial` can read opening balance AND Balance Sheet / SHU aggregates directly from `fiscal_monthly_summaries` (saving full scans of `loans`, `deposit_transactions`, `member_deposits`, `store_credit_payments`, `failed_debits`, etc.!), while still fetching only the selected month's `cash_flow`, `sales`, `sale_items`, and `loan_repayments` for the detail tables!
4. **Edit/Delete Date Shifts**:
   - When an endpoint updates a transaction's `transaction_date` (e.g. `cash-flow/[id].ts`, `cash-flow/audit.ts`, `loans/[id].ts`), dirty-marking must use `min(oldDate, newDate)` so both the old month and new month (and all subsequent months) cascade accurately.

---

## 7. Recommended Wave / Plan Breakdown

- **Plan 110-01 (Database & Core Cascade Engine):**
  - Create `migrations/0012_fiscal_monthly_summaries.sql` (schema with composite PK `(fiscal_year, period_month)`, zero extra secondary indexes, `is_dirty` flag).
  - Create `functions/lib/fiscalMonthlySummaries.ts` with:
    - `buildMarkFiscalMonthsDirtyStmt(db, ymd)` & `safeMarkFiscalMonthsDirty(db, ymd)`
    - `recalculateFiscalMonthlySummaries(db, { fromYear?, fromMonth?, toYear?, toMonth? })` (cascade from earliest dirty/requested month to target month, respecting `monthly_closings` / `SALDO_AWAL` cut-off rules)
    - `ensureFiscalMonthlySummariesFresh(db, targetYear, targetMonth)`
    - Unit tests for cascade math, cross-year Jan/Dec boundary, and dirty-flag logic.
- **Plan 110-02 (API Integration & Recalculate Endpoint):**
  - Create `functions/api/reports/financial/recalculate.ts` (`POST` Admin-only cascade recalculate endpoint).
  - Update `functions/api/reports/financial.ts` to use `fiscal_monthly_summaries` for `M-1` opening balance (and full-month Neraca/SHU summary acceleration) + return `fiscalMonthlySummaries` list for the active fiscal year so the frontend knows which months have data/status.
  - Wire `buildMarkFiscalMonthsDirtyStmt` / `safeMarkFiscalMonthsDirty` across all financial mutation endpoints (grouped cleanly: POS/Retail, Cash Flow, Deposits, Loans, Store Credit/Failed Debits, Purchases/Opname, Closings/Reset).
- **Plan 110-03 (Frontend Fiscal Month Picker & Tests):**
  - Update `src/pages/admin/laporan-keuangan/index.tsx`:
    - Replace `'Bulan Ini'` preset button with a Fiscal Month selector (`Januari`–`Desember` for `filteredFiscalYear`) + make `'Tahun 2026'` dynamic (`Tahun {filteredFiscalYear}`).
    - Add optional Admin "Hitung Ulang" trigger or status indicator for synced monthly summary.
    - Keep `vault-opening-balance-subtext` & `vault-archive-sync-badge` backward-compatible.
  - Add/update tests in `src/pages/admin/laporan-keuangan/index.test.tsx` and run full verification (`tsc`, `vitest`, `build`).
