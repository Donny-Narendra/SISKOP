# Phase 105 Research: Pencabutan Total Dependensi Supabase, Sinkronisasi Migrasi D1 Cloud, & Verifikasi Build Produksi SISKOP

> **Discovery Level:** 2 (Focused Codebase + Schema Audit)  
> **Scope:** Exact inventory of all remaining Supabase references across `src/`, `functions/`, `migrations/`, root configs, and tests; mapping to existing vs. missing Cloudflare D1 API routes; D1 schema gap analysis; and atomic wave/plan breakdown.

---

## 1. Executive Inventory Summary

| Category | Exact Count | Action Required |
|---|---:|---|
| **Core Supabase Infra (`src/`)** | **2** | Delete `src/lib/supabaseClient.ts` & `src/utils/supabasePagination.ts` once all callers are migrated |
| **Active Production Files Importing `supabaseClient`** | **41** | Migrate to Cloudflare Pages Functions (`/api/*`) + `apiFetch` / `useAuth()` (7 components, 9 pages, 22 services, 3 utils) |
| **Comment / Helper-Param / Legacy-UI-Banner Files** | **10** | Refactor `receiptGenerator.ts` param, remove legacy Supabase banners/checks, clean comments (9 in `src/`, 1 in `functions/`) |
| **Test Files Referencing `supabase`** | **64** (of 127 total) | 33 paired with migrating services/UI, 30 stale mocks on already-migrated files, 1 to delete (`supabasePagination.test.ts`) |
| **Existing `functions/api/**` Routes** | **52** | Reuse where supported; add **16 new D1 endpoint files** for uncovered domains |
| **Missing D1 Schema Objects** | **4** | Add `migrations/0006_remaining_tables_and_views.sql` (`system_settings`, `lebaran_disbursement_cycles`, `lebaran_disbursement_items`, `v_inventory_mutations` view) |
| **Config / Root Legacy Files** | **10** | Clean `package.json` (`@supabase/supabase-js`), `.env.example`, `.gitignore`, remove 6 root scratch/test scripts + `.env` |

Baseline verification:
- `npx tsc -p functions/tsconfig.json --noEmit` currently passes (exit code 0).
- `wrangler.toml` (`wrangler.toml:1-9`) is already configured for D1 (`siskop-db`, `migrations_dir = "migrations"`) with zero Supabase references.

---

## 2. Existing `functions/api/**` Endpoints (52 Files)

Already implemented and backed by D1:
- **Auth & Middleware:** `_middleware.ts`, `auth/login.ts`, `auth/logout.ts`, `auth/me.ts`, `auth/setup.ts`
- **Admin & Settings:** `manage-users.ts` (GET/POST/PUT/PATCH/DELETE, manages `users` + `user_restrictions`), `settings.ts` (GET/PUT/PATCH `cooperative_settings`), `audit-logs.ts` (GET/DELETE), `dashboard.ts` (GET)
- **Members:** `members/index.ts` (GET/POST), `members/[id].ts`, `members/batch.ts` (POST: satker, salary/THP, `member_lebaran_rates`, upsert)
- **Deposits / Savings:** `deposits/index.ts` (GET `member_deposits`, `deposit_transactions`, `deposit_types`), `deposits/transactions.ts` (POST atomic deposit/withdrawal + `cash_flow`), `deposits/types.ts` (CRUD), `deposits/import.ts` (POST)
- **Loans:** `loans/index.ts` (GET/POST), `loans/[id].ts`, `loans/[id]/approve.ts`, `loans/[id]/reject.ts`, `loans/active-same-type.ts`, `loans/import.ts`, `loans/matrix.ts`, `loans/products.ts` (CRUD), `loans/repayments.ts` (POST)
- **POS & Products:** `products/index.ts`, `products/[id].ts`, `products/categories.ts`, `products/stock-movements.ts` (GET/POST, also handles purchases), `pos/checkout.ts`, `pos/parked-notes.ts`, `pos/sales/[id].ts`, `pos/shifts.ts`, `store-credit/index.ts`, `store-credit/payments.ts`
- **Cash Flow, Failed Debits, Audit, Closing & Reports:** `cash-flow/index.ts`, `cash-flow/[id].ts`, `failed-debits/index.ts`, `failed-debits/payments.ts`, `audit-orphan/scan.ts`, `audit-orphan/sync.ts`, `settlements/index.ts`, `settlements/preview.ts`, `settlements/process.ts`, `monthly-closing/index.ts`, `monthly-closing/preview.ts`, `monthly-closing/save.ts`, `year-end/index.ts`, `year-end/preview.ts`, `year-end/close.ts`, `reports/financial.ts`, `reports/retail.ts`

---

## 3. Detailed Mapping of All 53 Non-Test Files

### 3A. Core Supabase Infrastructure to Delete (2 Files)
1. `src/lib/supabaseClient.ts:1-17` — Creates `@supabase/supabase-js` client from `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY`. **Action:** Delete in final wave.
2. `src/utils/supabasePagination.ts:2-27` — PostgREST `.range()` pagination helper (4 callers: `koperasiService.ts`, `memberService.ts`, `paidOffLoansReportService.ts`, `stockOpnameService.ts`). **Action:** Delete after callers migrate.

### 3B. Active Production Files Importing `supabaseClient` (41 Files)

#### Components (7 Files)
| # | File | Tables / Auth / RPCs Used | Target D1 Endpoint(s) | Status |
|---|---|---|---|---|
| 1 | `src/components/compliance/SavingsLedgerMatrixModal.tsx:17,506-541` | `anggota`, `deposit_types`, `member_deposits` | `/api/members`, `/api/deposits/types`, `/api/deposits` | **EXISTING** |
| 2 | `src/components/loans/LoanDetailModal.tsx:3,371` | `loans` | `/api/loans/[id]` | **EXISTING** |
| 3 | `src/components/members/MemberLedgerModal.tsx:3,34-35` | `deposit_transactions` | `/api/deposits?view=transactions&member_id=...` | **EXISTING** |
| 4 | `src/components/members/MemberMigrationDetailModal.tsx:4,158-187` | `member_deposits`, `loans` | `/api/deposits`, `/api/loans` | **EXISTING** |
| 5 | `src/components/members/VoluntaryWithdrawalModal.tsx:12,67,126` | `supabase.auth.getUser()`, `generateNextCompactRegister` | `useAuth()` + `/api/registers/next` | **NEW** (`registers/next`) |
| 6 | `src/components/pos/BayarBonModal.tsx:15,90` | `generateNextCompactRegister` | `/api/registers/next` | **NEW** (`registers/next`) |
| 7 | `src/components/pos/StoreCreditScheduleModal.tsx:20,58` | `generateNextCompactRegister` | `/api/registers/next` | **NEW** (`registers/next`) |

#### Pages (9 Files)
| # | File | Tables / Auth / RPCs Used | Target D1 Endpoint(s) | Status |
|---|---|---|---|---|
| 8 | `src/pages/admin/ApprovalPinjaman.tsx:14,311-315` | `VITE_SUPABASE_URL`, RPC `revert_active_loans_to_pending` | `/api/loans/revert-pending` (POST) | **NEW** |
| 9 | `src/pages/admin/BukuBesarBelanja.tsx:32,111-112` | `anggota` | `/api/members` | **EXISTING** |
| 10 | `src/pages/admin/ComplianceMatrix.tsx:53,717-1123` | `deposit_types`, `member_deposits`, `deposit_transactions`, `cash_flow` | `/api/deposits/*`, `/api/cash-flow` | **EXISTING** |
| 11 | `src/pages/admin/InputReturPembelian.tsx:30,114-117` | `supabase.auth.getUser()`, `pengelola` | `useAuth()` / `/api/auth/me` | **EXISTING** |
| 12 | `src/pages/admin/ManajemenReturPembelian.tsx:35,82-85` | `supabase.auth.getUser()`, `pengelola` | `useAuth()` / `/api/auth/me` | **EXISTING** |
| 13 | `src/pages/admin/penarikan-simpanan/BulkLebaranTab.tsx:17,179` | `supabase.auth.getUser()` | `useAuth()` / `/api/auth/me` | **EXISTING** |
| 14 | `src/pages/admin/penarikan-simpanan/index.tsx:3,169-173` | `supabase.auth.getUser()`, `generateNextCompactRegister` | `useAuth()` + `/api/registers/next` | **NEW** (`registers/next`) |
| 15 | `src/pages/admin/RekeningKoranSimpanan.tsx:32,256` | `supabase.auth.getUser()` | `useAuth()` / `/api/auth/me` | **EXISTING** |
| 16 | `src/pages/admin/StockOpnameAudit.tsx:4,162` | `supabase.auth.getUser()` | `useAuth()` / `/api/auth/me` | **EXISTING** |

#### Services (22 Files)
| # | File | Tables / Auth / RPCs Used | Target D1 Endpoint(s) | Status |
|---|---|---|---|---|
| 17 | `src/services/savingsWithdrawalService.ts:1` | Unused import only (0 callers in `src/`) | Remove dead import | **CLEANUP** |
| 18 | `src/services/savingsRateService.ts` (19 callers) | `savings_rate_tiers`, `member_lebaran_rates`, `deposit_types`, `anggota`, `audit_logs` | `/api/deposits/rates.ts` (GET/POST/PUT/DELETE) + `/api/members/batch` | **NEW** |
| 19 | `src/services/bulkWithdrawalService.ts` (9 callers) | `lebaran_disbursement_cycles`, `lebaran_disbursement_items`, `deposit_transactions`, `member_deposits`, `deposit_types`, `anggota`, `loans`; RPCs `execute_bulk_lebaran_disbursement`, `replay_lebaran_disbursement_cycles` | `/api/deposits/lebaran-cycles.ts`, `/api/deposits/lebaran-cycles/execute.ts`, `/api/deposits/lebaran-cycles/replay.ts` | **NEW** (+ D1 migration `0006`) |
| 20 | `src/services/savingsMatrixService.ts` (5 callers) | `anggota`, `deposit_types`, `member_deposits`, `deposit_transactions`, `savings_rate_tiers`, `sales`, `pengelola` (`users`), `audit_logs`, `system_settings`, `supabase.auth` | `/api/deposits/*`, `/api/members`, `/api/deposits/rates`, `/api/system-settings` | **NEW** (`system-settings`, `rates`) |
| 21 | `src/services/complianceService.ts` (7 callers) | `anggota`, `deposit_types`, `member_deposits`, `deposit_transactions`, `savings_rate_tiers`, `system_settings` | `/api/members`, `/api/deposits/*`, `/api/deposits/rates`, `/api/system-settings` | **NEW** (`system-settings`, `rates`) |
| 22 | `src/services/savingsBillingService.ts` (2 callers) | `deposit_types`, `member_deposits`, `deposit_transactions`, `savings_rate_tiers` | `/api/deposits/*`, `/api/deposits/rates` | **NEW** (`rates`) |
| 23 | `src/services/depositManagementService.ts` (5 callers) | `deposit_transactions` (+ legacy `monthly_deposit_commitments` fallback) | `/api/deposits`, `/api/deposits/transactions` | **EXISTING** |
| 24 | `src/services/voluntarySavingsService.ts` (2 callers) | `deposit_types`, `member_deposits`, `deposit_transactions`, `loans`, `cash_flow`, `generateNextCompactRegister` | `/api/deposits/*`, `/api/loans`, `/api/cash-flow`, `/api/registers/next` | **NEW** (`registers/next`) |
| 25 | `src/services/withdrawalReportService.ts` (1 caller) | `deposit_types`, `deposit_transactions`, `member_deposits`, `anggota`, `sales`, `loans` | `/api/reports/withdrawals.ts` (GET) | **NEW** |
| 26 | `src/services/shoppingSavingsLedgerService.ts` (4 callers) | `anggota`, `deposit_types`, `member_deposits`, `deposit_transactions`, `sales`, `sale_items`, `pengelola` (`users`) | `/api/reports/shopping-savings-ledger.ts` (GET) | **NEW** |
| 27 | `src/services/setoranService.ts` (6 callers) | `anggota`, `cash_flow`, `deposit_transactions`, `deposit_types`, `loans`, `loan_schedules`, `loan_repayments`, `member_deposits`, `savings_rate_tiers` (+ legacy fallbacks) | `/api/members`, `/api/deposits/*`, `/api/loans/*`, `/api/cash-flow`, `/api/deposits/rates` | **EXISTING** + **NEW** (`rates`) |
| 28 | `src/services/cashFlowAuditService.ts` (7 callers) | `cash_flow`, `system_settings` + dynamic audit cross-checks | `/api/cash-flow`, `/api/system-settings`, `/api/cash-flow/audit.ts` (GET) | **NEW** (`audit`, `system-settings`) |
| 29 | `src/services/memberService.ts` (7 callers) | `anggota`, `deposit_types`, `member_deposits`, `deposit_transactions`, `audit_logs`, `system_settings`; RPC `reset_all_members_data` | `/api/members/*`, `/api/deposits/*`, `/api/system-settings`, `/api/system/reset` | **NEW** (`system-settings`, `system/reset`) |
| 30 | `src/services/memberExcelService.ts` (3 callers) | `anggota`, `deposit_types`, `member_deposits`, `deposit_transactions`, `loan_types`, `loans`, `loan_schedules`, `loan_repayments` | `/api/members/batch`, `/api/deposits/import`, `/api/loans/import`, `/api/members`, `/api/deposits`, `/api/loans` | **EXISTING** |
| 31 | `src/services/batchUpdateService.ts` (1 caller) | `anggota`, `deposit_types`, `member_deposits`, `deposit_transactions`, `loans`, `loan_schedules`, `loan_repayments` | `/api/members/batch`, `/api/deposits/*`, `/api/loans/*` | **EXISTING** |
| 32 | `src/services/koperasiService.ts` (29 callers) | `loan_types`, `loans`, `pengelola` (`users`), `user_restrictions` (+ legacy `loan_installments`/`monthly_loan_commitments`) | `/api/loans/products`, `/api/loans`, `/api/manage-users` | **EXISTING** |
| 33 | `src/services/paidOffLoansReportService.ts` (2 callers) | `anggota`, `loan_types`, `loans`, `loan_schedules`, `loan_repayments` | `/api/loans` (or `/api/reports/paid-off-loans.ts` GET) | **NEW** (recommended) |
| 34 | `src/services/posSettingsService.ts` (6 callers) | `pos_settings`, RPCs `cleanup_expired_parked_sales`, `reset_pos_and_procurement_history`, reset deletes | `/api/pos/settings.ts` (GET/PUT/POST) | **NEW** |
| 35 | `src/services/purchaseReturnService.ts` (2 callers) | `suppliers`, `purchase_returns`, `purchase_return_items`, `products`; RPC `complete_return_claim` | `/api/suppliers.ts`, `/api/purchase-returns/index.ts`, `/api/purchase-returns/[id].ts`, `/api/purchase-returns/[id]/complete.ts` | **NEW** |
| 36 | `src/services/inventoryMutationService.ts` (2 callers) | `products`, `v_inventory_mutations` | `/api/products/mutations.ts` (GET) | **NEW** (+ D1 migration `0006`) |
| 37 | `src/services/stockOpnameService.ts` (5 callers) | `stock_opname_cycles`, `stock_opname_tasks`, `stock_opname_adjustments`, `products`, `product_categories`, `cashier_shifts`, `pengelola` (`users`), `v_inventory_mutations`; RPCs `get_opname_operators`, `get_operator_access_configs`, `admin_update_operator_access` | `/api/stock-opname/index.ts`, `/api/stock-opname/tasks.ts`, `/api/stock-opname/operators.ts` | **NEW** |
| 38 | `src/services/systemResetService.ts` (1 caller) | Dynamic table counts + RPC `reset_transactional_data_keep_masters` | `/api/system/reset.ts` (GET/POST, `requireAdmin`) | **NEW** |

#### Utilities (3 Files)
| # | File | Tables Used | Target D1 Endpoint(s) | Status |
|---|---|---|---|---|
| 39 | `src/utils/initialLoansParser.ts:2,68-122` | `anggota`, `loan_types` | `/api/members`, `/api/loans/products` | **EXISTING** |
| 40 | `src/utils/initialSavingsParser.ts:2,51-75` | `anggota` | `/api/members` | **EXISTING** |
| 41 | `src/utils/savingsMatrixExporter.ts:10,162-254` | `anggota`, `deposit_types`, `savings_rate_tiers`, `member_deposits` | `/api/members`, `/api/deposits/*`, `/api/deposits/rates` | **EXISTING** + **NEW** (`rates`) |

### 3C. Comment / Helper-Param / Legacy-UI-Banner Files (10 Files, No `supabaseClient` Import)
1. `src/utils/receiptGenerator.ts:130-148` — Refactor `generateNextCompactRegister` to call `apiFetch('/api/registers/next?...')` instead of accepting `supabaseClient`.
2. `src/pages/admin/PengaturanKasir.tsx:8,53,228-231` — Remove `isPosSettingsMigratedInSupabase()` call and legacy Supabase SQL Editor migration banner.
3. `src/pages/admin/PengaturanKoperasi.tsx:7,649,780-786,1524` — Remove `isTableMigratedInSupabase()` call and legacy Supabase SQL Editor migration banners.
4. `src/services/settingsService.ts:149` — Remove `isTableMigratedInSupabase()`.
5. `src/pages/admin/Kasir.tsx:19` — Clean comment (`// Supabase Products state`).
6. `src/services/loanService.ts:1333` — Clean comment.
7. `src/services/retail-report.service.ts:13` — Clean comment.
8. `src/services/settlementService.ts:179` — Clean comment.
9. `src/types/loan.ts:2` — Clean comment.
10. `functions/api/audit-orphan/scan.ts:1224` — Clean comment.

---

## 4. D1 Migrations & Schema Gap Analysis

Existing migrations in `migrations/`:
- `0001_core_auth_settings.sql` — `users` (already includes `can_access_pos`, `can_access_opname`, `opname_only_login` at L12-14), `user_restrictions`, `cooperative_settings`, `audit_logs`
- `0002_members_savings_loans.sql` — `anggota`, `deposit_types`, `savings_rate_tiers`, `member_lebaran_rates`, `member_deposits`, `deposit_transactions`, `loan_types`, `loans`, `loan_schedules`, `loan_repayments`
- `0003_pos_cashflow_closing.sql` — `product_categories`, `products`, `suppliers`, `purchases`, `purchase_items`, `purchase_returns`, `purchase_return_items`, `stock_movements`, `stock_opname_cycles`, `stock_opname_tasks`, `stock_opname_adjustments`, `pos_settings`, `cashier_shifts`, `sales`, `sale_items`, `parked_notes`, `store_credit_installment_plans`, `store_credit_schedules`, `store_credit_payments`, `cash_flow`, `failed_debits`, `failed_debit_transactions`, `member_clearance_logs`, `monthly_closings`, `monthly_member_summaries`, `rat_shu_settings`, `fiscal_year_closings`, `shu_member_distributions`
- `0004_member_deposits_balance.sql` — `ALTER TABLE member_deposits ADD COLUMN balance`
- `0005_year_end_schema_alignment.sql` — AD/ART columns on `rat_shu_settings` & `fiscal_year_closings` + `prior_year_adjustments`

### Tables Referenced in `src/` vs. D1 Schema (12 Differences)
- **4 genuinely missing objects → create `migrations/0006_remaining_tables_and_views.sql`:**
  1. `system_settings` (`key TEXT PRIMARY KEY, value TEXT, updated_at TEXT`) — stores `initial_savings_effective_date` (used by `complianceService.ts:423`, `memberService.ts:1725`, `savingsMatrixService.ts:252`, `cashFlowAuditService.ts:6976`).
  2. `lebaran_disbursement_cycles` — ported from `supabase/migrations/046_create_lebaran_disbursement_cycles.sql:7-20` + `035_lebaran_cycle_replay_and_recipients.sql:6-56` (`id`, `cycle_name`, `disbursement_date UNIQUE`, `cut_off_date`, `source_type`, `total_members`, `total_amount`, `status`, `notes`, `created_by`, `approved_by`, `approved_at`, `created_at`, `updated_at`).
  3. `lebaran_disbursement_items` — ported from `supabase/migrations/035_lebaran_cycle_replay_and_recipients.sql:77-86` (`id`, `cycle_id`, `member_id`, `nrp`, `member_name`, `bank_account`, `amount_disbursed`, `created_at`).
  4. `v_inventory_mutations` (SQLite `CREATE VIEW IF NOT EXISTS`) — ported from `supabase/migrations/027_create_inventory_mutation_view.sql:10-78` (union of `sale_items`+`sales`, `purchase_items`+`purchases`, `purchase_return_items`+`purchase_returns` keluar, and `purchase_return_items`+`purchase_returns` masuk klaim pengganti).
- **1 renamed table (already in D1):** `pengelola` → `users` (`0001_core_auth_settings.sql:5`).
- **7 legacy fallback table names (NO D1 table needed):** `loan_installments`, `monthly_deposit_commitments`, `monthly_loan_commitments`, `restock_invoices`, `restock_items`, `transaksi`, `transaksi_item` — only exist as obsolete Supabase fallback/cleanup references in `posSettingsService.ts`, `koperasiService.ts`, `depositManagementService.ts`, `setoranService.ts`.

---

## 5. Legacy Test Files Referencing `supabase` (64 of 127 Files)

Once `src/lib/supabaseClient.ts` is deleted, any test file importing or calling `vi.mock('../lib/supabaseClient', ...)` will fail Vite/Vitest resolution.
- **33 test files paired with services/pages migrating in Phase 105** (update mocks to `apiFetch` / `useAuth` as each service migrates):
  `SavingsLedgerMatrixModal.test.tsx`, `BukuBesarBelanja.test.tsx`, `ComplianceMatrix.test.tsx`, `BulkLebaranTab.test.tsx`, `penarikan-simpanan/index.test.tsx`, `batchUpdateService.test.ts`, `bulkWithdrawalService.test.ts`, `cashFlowAuditService.test.ts`, `complianceService.test.ts`, `depositManagementService.test.ts`, `inventoryMutationService.test.ts`, `koperasiService.test.ts`, `koperasiService.satker.test.ts`, `memberExcelService.test.ts`, `memberService.test.ts`, `payMemberPrincipalSavings.test.ts`, `posSettingsService.test.ts`, `purchaseReturnService.test.ts`, `savingsBillingService.test.ts`, `savingsMatrixService.test.ts`, `savingsMatrixService.lebaran.test.ts`, `savingsRateService.test.ts`, `savingsRateParity.test.ts`, `savingsWithdrawalService.test.ts`, `setoranService.test.ts`, `shoppingSavingsLedgerService.test.ts`, `stockOpnameService.test.ts`, `systemResetService.test.ts`, `withdrawalReportService.test.ts`, `initialLoansParser.test.ts`, `initialSavingsParser.test.ts`, `receiptGenerator.test.ts`, `savingsMatrixExporter.test.ts`.
- **30 test files on ALREADY-migrated files** (remove stale `vi.mock('../lib/supabaseClient')` / switch to `apiFetch` mocks):
  `LoginForm.test.tsx`, `MemberLebaranRateModal.test.tsx`, `BukaKasirModal.test.tsx`, `BukuBesarBonToko.test.tsx`, `laporan-keuangan/index.test.tsx`, `LaporanPinjamanLunas.test.tsx`, `CycleRecipientsModal.test.tsx`, `LebaranDatesTab.test.tsx`, `PengajuanPinjaman.test.tsx`, `PengaturanKoperasi.test.tsx`, `auditService.test.ts`, `cashFlowService.test.ts`, `cashierShiftService.test.ts`, `failedDebitService.test.ts`, `loanMatrixService.test.ts`, `loanService.test.ts`, `monthlyClosingService.test.ts`, `orphanAuditService.test.ts`, `posCheckoutService.test.ts`, `productExcelService.test.ts`, `purchaseInvoiceService.test.ts`, `purchaseService.test.ts`, `retailReport.test.ts`, `salaryImportService.test.ts`, `settingsService.test.ts`, `settlementService.test.ts`, `storeCreditLedgerService.test.ts`, `userService.test.ts`, `yearEndClosingService.test.ts`, `retailImporter.test.ts`.
- **1 test file to delete:** `src/utils/supabasePagination.test.ts`.

---

## 6. Config, Docs & Root Cleanup Audit

| File | Finding (`file:line`) | Action |
|---|---|---|
| `package.json` | `@supabase/supabase-js: ^2.117.2` (`package.json:29`) | Run `npm uninstall @supabase/supabase-js`; optionally add `"typecheck:functions": "tsc -p functions/tsconfig.json --noEmit"` |
| `.env.example` | Only `VITE_SUPABASE_*` & Supabase notes (`.env.example:1-8`) | Replace with Cloudflare Pages / D1 / `.dev.vars` (`JWT_SECRET`) example |
| `.gitignore` | Has `.wrangler/` & `.dev.vars` (`.gitignore:25-26`), **missing `.env` / `.env.local`** | Add `.env` and `.env.local` to `.gitignore` |
| `.env` | Contains live `VITE_SUPABASE_*` keys (`.env:1-3`) | Delete or empty local `.env` |
| `wrangler.toml` | Clean (`wrangler.toml:1-9`), already bound to `siskop-db` + `migrations` | No changes needed |
| `README.md` | Generic GSD template (`README.md:1-651`), 0 Supabase references | Optional: leave or add SISKOP D1 runbook section |
| Root scratch scripts | `scratch.ts`, `scratch_schema.js`, `test-connection.ts`, `test-insert.cjs`, `test-query.cjs`, `test.cjs` | Delete all 6 legacy Supabase scripts |
| `supabase/` folder | Legacy PostgreSQL migrations (`supabase/migrations/*`) | Confirm with user whether to delete or archive |

---

## 7. Unknowns & Caveats

1. **Remote D1 migration state:** Could not query remote Cloudflare D1 (`npx wrangler d1 migrations list siskop-db --remote`) during read-only research; executing `wrangler d1 migrations apply siskop-db --remote` (after adding `0006`) requires active Cloudflare auth / network during execution wave.
2. **Current `vitest` pass/fail baseline:** Full `npx vitest run` was not executed during research to keep discovery fast; the 30 stale test files on already-migrated services may already be failing or passing via mocked fallbacks — each cleanup plan should verify `npx vitest run` on its touched suites.

---

## 8. Recommended Atomic Wave / Plan Breakdown (2–3 Tasks Per Plan)

To keep every plan atomic (2–3 tasks max) and maintain green `npm run build` + `npx tsc -p functions/tsconfig.json --noEmit` + `npx vitest run` at every wave boundary:

- **Wave 1 — D1 Schema & Core Shared Endpoints (2 Plans, parallelizable after 105-01)**
  - **105-01:** Create `migrations/0006_remaining_tables_and_views.sql` (`system_settings`, `lebaran_disbursement_cycles`, `lebaran_disbursement_items`, `v_inventory_mutations`) + apply locally (`wrangler d1 migrations apply siskop-db --local`) + add `/api/system-settings.ts` & `/api/registers/next.ts` + refactor `receiptGenerator.ts`.
  - **105-02:** Add `/api/system/reset.ts` (counts + `reset_transactional_data_keep_masters` + `reset_all_members_data`) & `/api/loans/revert-pending.ts` + migrate `systemResetService.ts` & `ApprovalPinjaman.tsx`.

- **Wave 2 — Savings, Rates, Lebaran & Compliance Domain (3 Plans)**
  - **105-03:** Add `/api/deposits/rates.ts` + migrate `savingsRateService.ts`, `savingsBillingService.ts`, `depositManagementService.ts`, `savingsWithdrawalService.ts`.
  - **105-04:** Add `/api/deposits/lebaran-cycles.ts` (+ `/execute.ts`, `/replay.ts`) + migrate `bulkWithdrawalService.ts`, `voluntarySavingsService.ts`, `BulkLebaranTab.tsx`, `penarikan-simpanan/index.tsx`, `VoluntaryWithdrawalModal.tsx`, `RekeningKoranSimpanan.tsx`.
  - **105-05:** Migrate `complianceService.ts`, `savingsMatrixService.ts`, `savingsMatrixExporter.ts`, `ComplianceMatrix.tsx`, `SavingsLedgerMatrixModal.tsx`.

- **Wave 3 — Members, Loans, Setoran, Cash-Flow Audit & Reports (3 Plans)**
  - **105-06:** Migrate `memberService.ts`, `memberExcelService.ts`, `batchUpdateService.ts`, `initialLoansParser.ts`, `initialSavingsParser.ts`, `MemberLedgerModal.tsx`, `MemberMigrationDetailModal.tsx`.
  - **105-07:** Migrate `koperasiService.ts`, `setoranService.ts`, `LoanDetailModal.tsx`, plus add `/api/reports/paid-off-loans.ts` & migrate `paidOffLoansReportService.ts`.
  - **105-08:** Add `/api/cash-flow/audit.ts`, `/api/reports/withdrawals.ts`, `/api/reports/shopping-savings-ledger.ts` + migrate `cashFlowAuditService.ts`, `withdrawalReportService.ts`, `shoppingSavingsLedgerService.ts`, `BukuBesarBelanja.tsx`.

- **Wave 4 — POS Settings, Purchase Returns, Inventory Mutations & Stock Opname (2 Plans)**
  - **105-09:** Add `/api/pos/settings.ts`, `/api/suppliers.ts`, `/api/purchase-returns/*` + migrate `posSettingsService.ts`, `purchaseReturnService.ts`, `InputReturPembelian.tsx`, `ManajemenReturPembelian.tsx`, `BayarBonModal.tsx`, `StoreCreditScheduleModal.tsx`, `PengaturanKasir.tsx`, `PengaturanKoperasi.tsx`, `settingsService.ts`.
  - **105-10:** Add `/api/products/mutations.ts` & `/api/stock-opname/*` (`index.ts`, `tasks.ts`, `operators.ts`) + migrate `inventoryMutationService.ts`, `stockOpnameService.ts`, `StockOpnameAudit.tsx`.

- **Wave 5 — Test Suite Migration, Total Supabase Removal & Production Verification (2 Plans)**
  - **105-11:** Clean/update all remaining legacy `supabaseClient` mocks across the 63 test files (and delete `supabasePagination.test.ts`), plus clean the 6 remaining comment-only files.
  - **105-12:** Delete `src/lib/supabaseClient.ts`, `src/utils/supabasePagination.ts`, and 6 root scratch scripts; `npm uninstall @supabase/supabase-js`; update `.env.example` & `.gitignore`; sync D1 migrations (`--local` & `--remote`); verify 0 Supabase references + green `npm run build`, `npx tsc -p functions/tsconfig.json --noEmit`, and `npx vitest run`.
