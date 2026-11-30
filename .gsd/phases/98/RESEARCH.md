# Phase 98 Research: Roll-Forward Monthly Closing, Per-Member Snapshot & PDF/Excel Reporting

**Phase:** 98  
**Discovery Level:** 2 (Codebase & Architecture Research)  
**Target Objective:** `.gsd/ROADMAP.md:1734-1752`  
**Constraints:**
- Do NOT write to `public.audit_logs` on monthly closing saves.
- Follow Supabase Postgres best practices (explicit FK & composite indexes, RLS using `(SELECT public.is_active_staff())` / `(SELECT public.is_admin())`, `NOTIFY pgrst, 'reload schema'`).

---

## 1. Migration & DB Schema Conventions

### 1.1 Existing Migration Numbering & Recommended Filename
- Numbered migrations in `supabase/migrations/` span `001_set_initial_admin.sql` through `054_enrich_pos_cash_flow_descriptions.sql` (note `045_add_min_remaining_thp_to_koperasi_profile.sql`, `052_create_store_credit_installments.sql`, `053_enrich_withdrawal_cash_flow_descriptions.sql`, and `054_enrich_pos_cash_flow_descriptions.sql` already exist).
- All recent migrations since 19 Nov 2026 use the chronological `YYYYMMDD_<slug>.sql` format, ending at `20261129_create_failed_debits.sql`.
- **Recommended non-conflicting filename:**  
  `supabase/migrations/20261130_create_monthly_member_summaries.sql`

### 1.2 RLS Helpers & Policy Pattern (Matching `037_create_monthly_closings.sql`)
- `public.is_active_staff()` is defined and hardened in `supabase/migrations/034_pengelola_deactivation_lifecycle.sql:20-33` (`SECURITY DEFINER`, `SET search_path = public`, requires `public.pengelola.id = auth.uid()`, `COALESCE(is_active, true) = true`, and `role IN ('admin', 'kasir', 'operator')`).
- `public.is_admin()` is defined in `supabase/migrations/037_create_monthly_closings.sql:5-21` (`SECURITY DEFINER`, `SET search_path = public`, checks `app_metadata ->> 'role' = 'admin'` or active `role = 'admin'` in `public.pengelola`).
- `public.monthly_closings` enforces strict staff/admin RLS (`supabase/migrations/037_create_monthly_closings.sql:60-73`) — **not** permissive `USING (true)`:
  - `FOR SELECT USING ((SELECT public.is_active_staff()))` (initPlan-wrapped scalar subquery per Postgres RLS performance best practice)
  - `FOR ALL USING ((SELECT public.is_admin())) WITH CHECK ((SELECT public.is_admin()))`
  - `GRANT ALL ON TABLE public.monthly_closings TO authenticated, service_role;`
  - Ends with `NOTIFY pgrst, 'reload schema';` (`037_create_monthly_closings.sql:75`).
- `public.monthly_member_summaries` should mirror these exact RLS policies and grants.

### 1.3 `updated_at` Trigger Helpers
- **No generic `updated_at` trigger function exists anywhere in `supabase/migrations/`.** Only 5 triggers exist across the entire migrations folder (`on_auth_user_created` in `002`, `trg_anggota_resignation` in `013`/`039`, `trg_audit_deposit_tx_delete` in `034`, `trg_loan_repayments_receipt` in `041`/`20261124`).
- Therefore, `20261130_create_monthly_member_summaries.sql` must define its own idempotent trigger function:
  ```sql
  CREATE OR REPLACE FUNCTION public.set_monthly_member_summaries_updated_at()
  RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public
  AS $$
  BEGIN
    NEW.updated_at := now();
    RETURN NEW;
  END;
  $$;
  ```
  and attach `BEFORE UPDATE ON public.monthly_member_summaries` (idempotently via `DROP TRIGGER IF EXISTS ...; CREATE TRIGGER ...;`).

### 1.4 Required Extra Columns on `public.monthly_closings` for YTD Roll-Forward
Comparing `public.monthly_closings` (`supabase/migrations/037_create_monthly_closings.sql:23-55`) against `MonthlyClosingSnapshot` (`src/services/monthlyClosingService.ts:9-40`):

| Metric in `MonthlyClosingSnapshot` | Present in `037_create_monthly_closings.sql`? | Action Needed |
|---|---|---|
| `monthly_revenue`, `monthly_cogs`, `monthly_financing_margin`, `monthly_opex`, `monthly_net_shu`, `ytd_net_shu` | Yes (`037:41-46`) | Keep |
| `monthly_opname_impact` | **Missing** | `ALTER TABLE ... ADD COLUMN IF NOT EXISTS monthly_opname_impact numeric NOT NULL DEFAULT 0;` |
| `ytd_revenue` | **Missing** | `ALTER TABLE ... ADD COLUMN IF NOT EXISTS ytd_revenue numeric NOT NULL DEFAULT 0;` |
| `ytd_cogs` | **Missing** | `ALTER TABLE ... ADD COLUMN IF NOT EXISTS ytd_cogs numeric NOT NULL DEFAULT 0;` |
| `ytd_financing_margin` | **Missing** | `ALTER TABLE ... ADD COLUMN IF NOT EXISTS ytd_financing_margin numeric NOT NULL DEFAULT 0;` |
| `ytd_opname_impact` | **Missing** | `ALTER TABLE ... ADD COLUMN IF NOT EXISTS ytd_opname_impact numeric NOT NULL DEFAULT 0;` |
| `ytd_opex` | **Missing** | `ALTER TABLE ... ADD COLUMN IF NOT EXISTS ytd_opex numeric NOT NULL DEFAULT 0;` |

- `monthly_gross_profit` (`monthly_revenue - monthly_cogs`) and `ytd_gross_profit` (`ytd_revenue - ytd_cogs`) remain derived so they cannot drift from revenue/COGS.
- Adding these 6 columns lets Month `M` accumulate `ytd_* = prev.ytd_* + monthly_*` directly from `M-1` (and reset `ytd_* = monthly_*` on Month `1` / January) without rescanning months `1..M-1`.
- **Legacy row guard:** Pre-Phase-98 rows in `monthly_closings` will default these 6 columns to `0`. If `prev.period_month >= 1 && prev.fiscal_year === year` has `prev.ytd_net_shu !== 0` while all newly added `ytd_*` columns are `0` (or `monthly_member_summaries` for `M-1` is empty), the roll-forward engine must detect the incomplete legacy archive and fall back cleanly (rescanning YTD / pre-month-M member balances rather than adding onto `0`).
- **TypeScript compatibility note:** Make the 6 new fields optional (`?: number`) on `MonthlyClosingRecord` (`src/services/monthlyClosingService.ts:42-73`) so existing test fixtures in `src/pages/admin/TutupBuku.test.tsx:190-222` and `src/utils/yearEndClosingPdf.test.ts:86-117` continue compiling without breakage.
- **Transactional Reset compatibility:** `public.reset_transactional_data_keep_masters` (`supabase/migrations/20261120_add_reset_transactional_data_rpc.sql:18-84`) dynamically truncates all `public` tables not in the 9-table master whitelist (`anggota`, `deposit_types`, `koperasi_profile`, `loan_types`, `pengelola`, `pos_settings`, `product_categories`, `products`, `savings_rate_tiers`, `schema_migrations`). Thus `monthly_member_summaries` will be truncated automatically on reset without editing the RPC.

### 1.5 Indexing Plan for `public.monthly_member_summaries`
Per Supabase Postgres best practices (explicit indexes on FK columns and query filter paths):
- `UNIQUE (fiscal_year, period_month, member_id)` (composite unique constraint for upsert `onConflict: 'fiscal_year,period_month,member_id'` and period-ordered fetches).
- `CREATE INDEX IF NOT EXISTS idx_mms_member_id ON public.monthly_member_summaries (member_id);` (FK `member_id REFERENCES public.anggota(id) ON DELETE CASCADE` is not auto-indexed in Postgres).
- `CREATE INDEX IF NOT EXISTS idx_mms_year_month_status ON public.monthly_member_summaries (fiscal_year, period_month, member_status);` (fast filtering of `ACTIVE` rows by `TutupBuku` / `yearEndClosingService`).
- If optional `closing_id uuid REFERENCES public.monthly_closings(id) ON DELETE CASCADE` is included, also add `CREATE INDEX IF NOT EXISTS idx_mms_closing_id ON public.monthly_member_summaries (closing_id);`.

---

## 2. Roll-Forward Domain Tables & Accounting Math

### 2.1 (a) `anggota` & Resigned Member Clearance Lifecycle
- **Schema:** `id uuid`, `nrp text UNIQUE NOT NULL`, `nama text NOT NULL`, `status text` (`'aktif' | 'nonaktif'`, legacy `'keluar'`), `membership_status varchar(30)` (`'ACTIVE' | 'SUSPENDED' | 'PENDING_RESIGNED' | 'READY_TO_RESIGN' | 'RESIGNED' | 'BLOCKED'`, `supabase/migrations/039_add_suspended_membership_status.sql:6-13`), `updated_at timestamptz` (`supabase/migrations/039_add_updated_at_to_anggota.sql:6-7`).
- **Active predicate** (used identically in `src/services/monthlyClosingService.ts:334-342` and `src/services/yearEndClosingService.ts:1160-1169`):
  `String(m.status || 'aktif').toLowerCase() === 'aktif' && String(m.membership_status || 'ACTIVE').toUpperCase() === 'ACTIVE'`.
- **Resigned predicate:** Reuse `isResignedMemberRecord(m)` from `src/utils/clearanceCashFlowFormat.ts:34-41` (`mst === 'RESIGNED' || st === 'keluar' || (!mst && st === 'nonaktif')`), which accurately separates permanently resigned members from `SUSPENDED` / `BLOCKED` / `PENDING_RESIGNED`.
- **NRP prefix mutation:** `trg_anggota_resignation` (`013_member_resignation_nrp_trigger.sql:40`, revised in `039_add_suspended_membership_status.sql:21-49`) prepends `'(lama X) '` to `anggota.nrp` when transitioning to `RESIGNED`/`PENDING_RESIGNED`. `stripResignedNrpPrefix()` exists at `src/utils/clearanceCashFlowFormat.ts:23-28`. Store denormalized `member_nrp` and `member_name` snapshots on `monthly_member_summaries`.
- **CRITICAL — How resignation clearance actually writes to the DB:**
  - `process_instant_payoff_clearance` (`supabase/migrations/047_settle_loan_schedules_on_clearance.sql:7-105`) and `settlementService.processInstantPayoff` (`src/services/settlementService.ts:409-454`):
    1. Settle unpaid `loan_schedules`, insert `loan_repayments` (`payment_method = COALESCE(p_payment_method, 'POTONG_SIMPANAN_KLIRING')`), set `loans.status = 'completed', sisa_pinjaman = 0` (`047:40-89`).
    2. Update `anggota` to `status = 'nonaktif', membership_status = 'RESIGNED'` (`047:92-94`).
    3. Insert an audit row into `public.member_clearance_logs` (`anggota_id, settlement_type, total_savings, total_loans, net_amount, payment_method, notes, processed_by, created_at`) (`010_member_resignation_settlement.sql:24-35`, `047:97-101`).
    4. Insert 1 cash flow row into `public.cash_flow` with `category = 'KLIRING_ANGGOTA_KELUAR'`, `reference_id = memberId`, `direction = netSettlement > 0 ? 'out' : 'in'` (`src/services/settlementService.ts:249-404`).
    5. **DOES NOT insert `withdrawal` or `termination` rows into `deposit_transactions`** (`supabase/migrations/010_member_resignation_settlement.sql:76-78`). A codebase grep confirms **no service inserts `transaction_type = 'termination'`** (only read filters exist in `memberService.ts:1862`, `withdrawalReportService.ts:247,251`, `monthlyClosingService.ts:400`, `yearEndClosingService.ts:1209`).
- **Roll-Forward Rule for `RESIGNED` Members:**
  - Resolve each resigned member's clearance date using the exact precedence already established in `src/services/cashFlowAuditService.ts:1253-1272`:
    1. Latest `member_clearance_logs.created_at` for `anggota_id` (query `member_clearance_logs` with `isMissingTableOrSchemaErr` fallback),
    2. Matching `cash_flow` row with `isMemberClearanceCategory(category)` and `reference_id = memberId` (or NRP match),
    3. Explicit clearance `deposit_transactions` (`isClearanceWithdrawalTx` at `clearanceCashFlowFormat.ts:46-65` or `transaction_type === 'termination'`),
    4. Clearance `loan_repayments` (`isClearanceLoanRepayment` at `clearanceCashFlowFormat.ts:70-80`),
    5. Fallback `anggota.updated_at` (only if `isResignedMemberRecord(m)`).
  - **Lifecycle across months:**
    - If `clearanceDate > monthEndDate`: member was still `ACTIVE` at end of Month `M` (exclude from resignation zeroing in Month `M`).
    - If `clearanceDate` falls within `[monthStartDate..monthEndDate]` (or member had `opening_* > 0` in Month `M-1` and is now `RESIGNED` without a later clearance date): record row with `member_status = 'RESIGNED'`; if no explicit clearance `deposit_transactions` zeroed their savings, synthesize the clearance withdrawal into `out_pokok/out_wajib/out_belanja/out_lebaran` so `closing_* = 0` and `closing_savings_total = 0` (matching the `KLIRING_ANGGOTA_KELUAR` cash outflow!). Similarly zero any residual `closing_loan` / `closing_store_credit` if settled on clearance.
    - If `clearanceDate < monthStartDate` (or resigned prior to bootstrap with no Month `M` mutations and `opening == 0`, as in `monthlyClosingService.test.ts:135,148`): omit from Month `M` summary rows (so Month `M+1` onward stays clean and `SUM(closing_savings_total) === totalSavingsBalance`).

### 2.2 (b) `member_deposits` & `deposit_transactions`
- **Tables:**
  - `member_deposits`: `id, member_id, deposit_type_id, balance` (`src/services/monthlyClosingService.ts:363`).
  - `deposit_types`: `id, code, name` mapped via `normalizeDepositTypeCode(dt.code || dt.name)` (`src/services/savingsRateService.ts`, used at `monthlyClosingService.ts:355`) to `'POKOK' | 'WAJIB' | 'BELANJA' | 'LEBARAN'`.
  - `deposit_transactions`: `id, member_deposit_id, transaction_type ('deposit' | 'withdrawal' | 'termination'), amount, for_year, for_month, description, reference_no, notes, created_at` (`monthlyClosingService.ts:378`, `034_add_audit_and_reference_to_deposit_transactions.sql:6-10`; note `transaction_date` is populated by some RPCs like `033_create_atomic_pos_checkout_rpc.sql:268`, but `monthlyClosingService.ts:389-396` canonically uses `created_at` with fallback to `for_year`/`for_month`).
- **Date partitioning & math:**
  - `deposit` adds to `in_{bucket}`; `withdrawal` or `termination` adds to `out_{bucket}` (`monthlyClosingService.ts:398-402`).
  - **Bootstrap (no `M-1` archive):** For `member_deposits` with `deposit_transactions` rows, `opening_{bucket}` = net sum of txs `< monthStartDate` (or `for_year/for_month < year/month` when `created_at` absent). For legacy `member_deposits` with zero rows in `deposit_transactions` (`!mdHasAnyTx.has(mdId)`), use `Math.max(0, Number(md.balance || 0))` as `opening_{bucket}` (`monthlyClosingService.ts:415-417`).
  - **Roll-Forward (from `M-1` `monthly_member_summaries`):** `opening_{bucket} = prevMember.closing_{bucket}`; only scan `deposit_transactions` in `[monthStartDate..monthEndDate]` for `in_{bucket}` / `out_{bucket}`.
  - Per bucket: `closing_{bucket} = Math.max(0, Math.round(opening_{bucket} + in_{bucket} - out_{bucket}))`.
  - `closing_savings_total = closing_pokok + closing_wajib + closing_belanja + closing_lebaran`.
  - **Invariant:** `SUM(member.closing_pokok) === snapshot.savingsPokok`, ..., `SUM(member.closing_savings_total) === snapshot.totalSavingsBalance`.

### 2.3 (c) `loans` & `loan_repayments` (Exact Reconciliation Math)
- **Tables & columns:**
  - `loans`: `id, member_id, loan_number, amount, principal_amount, sisa_pinjaman, status, disbursed_at, start_date, created_at, cost_price, markup_amount, refinanced_loan_id, topup_settlement_amount` (`monthlyClosingService.ts:433`, `051_add_loan_topup_columns.sql:1-3`, `20261119_add_markup_goods_financing.sql:56-63`).
  - `loan_repayments`: `id, loan_id, schedule_id, amount_paid, principal_portion, margin_portion, payment_date, payment_method, receipt_number, notes` (`monthlyClosingService.ts:450`, `20261119:86-90`, `041_add_loan_repayments_receipt_trigger.sql`).
- **How `sisa_pinjaman` decrements (VERIFIED IN SQL & TS):**
  - On loan activation: `sisa_pinjaman = v_principal` where `v_principal = COALESCE(principal_amount, amount)` (`043_create_atomic_loan_transactions_rpc.sql:63`, `loanService.ts:1660`). For `GOODS_MARKUP` financing, `principal_amount = cost_price + markup_amount` (`loanService.ts:168-172`, `20261119:65-70`).
  - On repayment: `v_sisa_pinjaman := GREATEST(0, v_principal - v_total_paid_all)` where `v_total_paid_all = SUM(loan_repayments.amount_paid)` (`043:305`, `049:305`, `20261124_fix_proportional_margin_recalc.sql:397`).
  - **Therefore, `sisa_pinjaman` ALWAYS decrements by total `amount_paid`, NOT `principal_portion`.**
- **CRITICAL Special `payment_method` & Lifecycle Rules:**
  1. **`TOPUP_COMPENSATION`** (`src/services/loanService.ts:1888-1927`):
     - When a borrower refinances/tops up a loan, the old loan gets a `loan_repayments` row with `payment_method = 'TOPUP_COMPENSATION'` and `amount_paid = settlementAmt`, and old `loans.status = 'paid_off', sisa_pinjaman = 0`. Meanwhile the new loan enters with full `principal_amount`.
     - **For loan receivable roll-forward (`paid_loan` / `closing_loan`):** `TOPUP_COMPENSATION` **MUST BE INCLUDED** in `paid_loan` (otherwise `opening_loan + new_loan - paid_loan` double-counts the refinanced balance and diverges from `totalLoanReceivable`).
     - **For SHU / financing margin (`monthlyFinancingMargin` / `ytd_loan_margin`):** `TOPUP_COMPENSATION` **MUST BE EXCLUDED** (`monthlyClosingService.ts:665`, `yearEndClosingService.ts:1303`).
  2. **`SALDO_AWAL_MIGRASI` vs legacy `SALDO_AWAL`** (`src/services/loanService.ts:813-826`, `src/services/orphanAuditService.ts:307-353`):
     - Per-period migration repayments have `payment_method = 'SALDO_AWAL_MIGRASI'` (receipt `KW-MIGRASI/{loan_number}/B{period_number}`) with `payment_date <= todayDate` (Phase 97). They are genuine repayments that decrement `sisa_pinjaman`.
     - Legacy lump-sum rows have `payment_method = 'SALDO_AWAL'` or `'MIGRASI_AWAL'` (with `schedule_id = null` or notes containing `'total terangsur saldo awal'`). Deduplicate per loan via `filterRedundantLegacySaldoAwalRepayments` (`src/services/orphanAuditService.ts:336-353`) before computing receivable balances, and always exclude `SALDO_AWAL` from margin/SHU (`monthlyClosingService.ts:665`).
  3. **Clearance Loan Payoffs** (`047_settle_loan_schedules_on_clearance.sql:54-68`):
     - Recorded in `loan_repayments` with `payment_method = COALESCE(p_payment_method, 'POTONG_SIMPANAN_KLIRING')` and `amount_paid = v_shortfall`; sets `loans.status = 'completed', sisa_pinjaman = 0`. Including these in `paid_loan` automatically brings `closing_loan` to `0`.
  4. **Historical `paid_off` / `completed` loan trap in existing code:**
     - Current `monthlyClosingService.ts:487-488` skips loans where `status !== 'active' && status !== 'approved'`. If Loan A was active in Month `M` and later marked `'paid_off'` / `'completed'` in Month `M+1` (e.g., via normal payoff, topup, or clearance), skipping it when calculating Month `M` understates Month `M` receivables!
     - **Correct status filter for historical/bootstrap loan valuation:** Exclude only never-disbursed loans (`pending`, `rejected`) — keep `active`, `approved`, `berjalan`, `disbursed`, `paid_off`, `completed`, `lunas`, `paid`. When reconstructing historical balance at `cutoffDate`:
       - If `sisa_pinjaman != null`: `currentRem = (isClosedStatus ? 0 : Math.max(0, Number(loan.sisa_pinjaman)))`, `remainingAtCutoff = Math.min(principal || currentRem + paidAfterCutoff, currentRem + paidAfterCutoff)` — where `paidAfterCutoff` includes ALL valid repayments (`payment_date > cutoffDate`), **including** `TOPUP_COMPENSATION`, `SALDO_AWAL_MIGRASI`, and clearance payoffs (after `filterRedundantLegacySaldoAwalRepayments`).
       - Otherwise (`sisa_pinjaman == null`): `remainingAtCutoff = Math.max(0, principal - paidUpToCutoff)`.
       - Note: verify for existing test `monthlyClosingService.test.ts:195-232`: `loan-1` (`principal=2,000,000`, `sisa_pinjaman=1,200,000`, `rep-oct=300k`, `rep-nov=300k`, `rep-dec=200k`):
         - `opening_loan` (Nov 1) = `1,200,000 + 300,000 + 200,000 = 1,700,000`
         - `new_loan` (Nov) = `0`
         - `paid_loan` (Nov) = `300,000`
         - `closing_loan` (Nov 30) = `1,700,000 + 0 - 300,000 = 1,400,000` — reconciles 100% with `totalLoanReceivable = 1,400,000` and `activeLoanCount = 1`!
     - **Active Loan Count (`activeLoanCount`):** Count individual loans with `remainingAtMonthEnd > 0` (since 1 member can hold multiple concurrent loan types, e.g., Cash Loan + Goods Financing, `activeLoanCount` is per-loan count, while `totalLoanReceivable === SUM(member.closing_loan)`).
     - **Margin per member (`monthly_loan_margin` / `ytd_loan_margin`):** Use `calculateRepaymentPortions` (`src/services/loanService.ts:255-316`) for repayments in Month `M` excluding `SALDO_AWAL` and `TOPUP_COMPENSATION` (same logic as `monthlyClosingService.ts:693-721`), attributed to `loan.member_id`.

### 2.4 (d) `sales` & `store_credit_payments`
- **Schemas:**
  - `sales` (`016_create_pos_sales_tables.sql:1-15`): `id, sale_number, member_id (nullable), total_amount, paid_cash, paid_deposit, paid_credit, payment_scheme, sale_status ('completed'), created_at`.
  - `store_credit_payments` (`038_create_store_credit_payments_table.sql:4-13`, verified at `src/services/storeCreditLedgerService.ts:1231`): `id, sale_id (FK sales ON DELETE SET NULL), amount, payment_date, receipt_number, notes, created_by, created_at`. **There is NO `member_id` column on `store_credit_payments`.**
- **Cross-Month Resolution Requirement:**
  - In Month `M` roll-forward, if only Month `M` `sales` are queried initially, any `store_credit_payments` row in Month `M` paying off an **older credit sale** (`created_at < monthStartDate`) will reference a `sale_id` missing from Month `M`'s `saleToMember` map.
  - **Solution:** Collect all `missingSaleIds = unique(monthScPayments.map(p => p.sale_id).filter(id => id && !saleToMember.has(id)))` and resolve them with `fetchInChunks('sales', 'id, member_id', 'id', missingSaleIds, 250)` (`src/services/monthlyClosingService.ts:127-148`).
- **Store Credit Roll-Forward Math:**
  - `new_store_credit` = `SUM(sales.paid_credit)` for completed sales in Month `M` with `member_id = m`.
  - `paid_store_credit` = `SUM(store_credit_payments.amount)` in Month `M` mapped via `sale_id -> member_id = m`.
  - `closing_store_credit = Math.max(0, Math.round(opening_store_credit + new_store_credit - paid_store_credit))`.
  - Edge case: `store_credit_payments` with `sale_id IS NULL` (from `ON DELETE SET NULL`) or credit sales with `member_id IS NULL` cannot attach to a member row; in production Phase 25 restricts non-members to cash-only, so `SUM(member.closing_store_credit)` equals `totalStoreCreditReceivable` whenever `unlinkedCreditPayments === 0`.
- **Member Shopping Contribution (`monthly_shopping` / `ytd_shopping`):**
  - Matches `yearEndClosingService.ts:1241-1250`: `SUM(Math.max(0, Number(s.total_amount ?? 0)))` across all completed sales (`!sale_status || sale_status.toLowerCase() === 'completed'`) in Month `M` where `s.member_id = m` (includes cash, deposit, and store-credit POS purchases).
  - **YTD Roll-Forward:** If `periodMonth === 1`, `ytd_shopping = monthly_shopping` and `ytd_loan_margin = monthly_loan_margin`; else `ytd_shopping = prev.ytd_shopping + monthly_shopping` and `ytd_loan_margin = prev.ytd_loan_margin + monthly_loan_margin`.

---

## 3. MonthlyClosing Service, UI & Existing Callers/Tests

### 3.1 All Imports & Usages Across `src/`
Grep of `monthlyClosingService` and `monthlyClosingPdfExporter` across `src/**/*.{ts,tsx}` returned **7 files**:
1. `src/pages/admin/MonthlyClosing.tsx:21-30` — imports `calculateMonthlySnapshot`, `getMonthNameId`, `getMonthlyClosingsByYear`, `MONTH_NAMES_ID`, `saveMonthlyClosing`, `MonthlyClosingRecord`, `MonthlyClosingSnapshot`, `exportMonthlyClosingPdf`.
2. `src/pages/admin/TutupBuku.tsx:54-59` — imports `calculateMonthlySnapshot`, `getMonthNameId`, `getMonthlyClosingsByYear`, `MONTH_NAMES_ID`, `MonthlyClosingRecord`, `exportMonthlyClosingPdf`.
3. `src/pages/admin/TutupBuku.test.tsx:9-12` — imports `MONTH_NAMES_ID`, `MonthlyClosingRecord` (fixture at lines 190-222).
4. `src/services/monthlyClosingService.test.ts:26-30` — tests `calculateMonthlySnapshot`, `getMonthlyClosingsByYear`, `saveMonthlyClosing`.
5. `src/utils/monthlyClosingPdfExporter.ts:7-11` — imports `getMonthNameId`, `MonthlyClosingRecord`, `MonthlyClosingSnapshot`.
6. `src/utils/yearEndClosingPdfExporter.ts:10-14` — imports `getMonthNameId`, `MONTH_NAMES_ID`, `MonthlyClosingRecord`.
7. `src/utils/yearEndClosingPdf.test.ts:8` — imports `MonthlyClosingRecord` (fixture at lines 86-117).

### 3.2 Existing Signatures in `src/services/monthlyClosingService.ts`
- `export const MONTH_NAMES_ID` (`:83-96`) & `export function getMonthNameId(month: number): string` (`:98-100`).
- `export async function calculateMonthlySnapshot(year: number, month: number): Promise<MonthlyClosingSnapshot>` (`:195-809`).
  - Note: Phase 98 can extend `MonthlyClosingSnapshot` with optional `memberSummaries?: MonthlyMemberSummaryRow[]`, `rollForwardSource?: { fiscalYear: number; periodMonth: number } | null`, and/or return member summaries alongside the aggregate snapshot (keeping existing numeric fields 100% backwards-compatible).
- `export async function saveMonthlyClosing(payload: SaveMonthlyClosingPayload): Promise<MonthlyClosingRecord>` (`:815-902`).
  - **CRITICAL CHANGE REQUIRED:** Remove `import { insertAuditLog } from './auditService';` (`:7`) and remove the entire `insertAuditLog(...)` block (`:886-899`). **Zero writes to `public.audit_logs`.**
  - Add sequential month validation (if any approved closing exists in `fiscalYear` with `period_month < M` and `M-1` is not approved, reject with `"Harap sahkan Rekap Akhir Bulan [Nama Bulan M-1] terlebih dahulu agar estafet saldo awal berurutan."`).
  - Batch-upsert `monthly_member_summaries` in chunks of 250 rows (`onConflict: 'fiscal_year,period_month,member_id'`), plus delete stale member rows for `(fiscal_year, period_month)` no longer in the recomputed set so resigned-zeroed drops stay clean.
  - Implement Soft Archive Cascade Refresh for already-approved subsequent months `M+1..12` in the same `fiscalYear` (preserving each month's `minutes_number`, `meeting_date`, `attendees`, `evaluation_notes`).
- `export async function getMonthlyClosingsByYear(year: number): Promise<MonthlyClosingRecord[]>` (`:907-934`).
- **New exported helper needed:** `getMonthlyMemberSummaries(year: number, month: number): Promise<MonthlyMemberSummaryRecord[]>` (using `fetchAllPaginatedSafe` with `.eq('fiscal_year', year).eq('period_month', month)` and `isMissingTableOrSchemaErr` graceful fallback to `[]`).

### 3.3 `src/pages/admin/MonthlyClosing.tsx` Structure (830 lines)
- State & Query Params (`:72-112`): `fiscalYear`, `periodMonth`, `snapshot`, `yearlyClosings`, `loading`, `saving`, `printingRowMonth`, minutes form states (`minutesNumber`, `meetingDate`, `attendees`, `evaluationNotes`), `currentRecord`, `closingByMonthMap`.
- Data loading (`:133-153`): `loadMonthData` calls `calculateMonthlySnapshot(y, m)` + `getMonthlyClosingsByYear(y)`.
- Handlers:
  - `handleSaveMonthlyClosing` (`:191-222`): calls `saveMonthlyClosing`, updates `yearlyClosings` — **note:** once Cascade Refresh updates `M+1..12`, reload `getMonthlyClosingsByYear(fiscalYear)` after save so the 12-month archive table reflects cascaded numbers immediately!
  - `handlePrintCurrentPdf` (`:224-242`): calls `exportMonthlyClosingPdf` — must pass `memberSummaries`.
  - `handleDownloadRowPdf` (`:244-269`): downloads PDF for any archived row in the 12-month table — must load/pass `memberSummaries` (via `getMonthlyMemberSummaries` with fallback to `rowSnapshot.memberSummaries`).
- JSX Sections:
  - Header & Period Selectors (`:276-354`): month/year dropdowns, `Sinkronkan Ulang`, `Cetak Berita Acara (PDF)` — natural place for **Ekspor Excel (.xlsx)** button (and/or inside the Member Breakdown card header).
  - Bagian 1: Ringkasan Kas & Posisi Neraca Akhir Bulan (`:365-482`) — 4 cards.
  - Bagian 2: Kinerja Usaha & Akumulasi SHU Sementara (`:484-629`) — 2 cards (Bulan Terpilih vs YTD).
  - **NEW Panel insertion point (between Bagian 2 & Bagian 3, or Bagian 3 before Form / after Form):** *Rincian Posisi Keuangan per Anggota Akhir Bulan* (search NRP/Nama, pagination `10 / 25 / 50 / 100`, status badge `Aktif` / `Keluar / Kliring`, `TOTAL SELURUH ANGGOTA` footer row reconciling 100% with Bagian 1).
  - Bagian 3: Form Pengesahan & Notulensi Rapat Evaluasi Bulanan (`:631-726`).
  - Bagian 4: Tabel Arsip 12 Bulan Tahun Buku (`:728-824`).

### 3.4 `src/services/monthlyClosingService.test.ts` Assertions (370 lines)
- Mock setup (`:3-54`): mocks `supabase.from`, `supabase.auth.getUser`, and `./auditService` (`mockInsertAuditLog`). `createTableMock` supports `select`, `eq`, `in`, `gte`, `lte`, `order`, `upsert` (note: does NOT yet mock `delete`, `lt`, `gt`, `neq`, `maybeSingle` — update `createTableMock` when testing roll-forward/cascade/member summaries).
- Test 1 (`:63-295`): full snapshot calculation for Nov 2026 (`openingCashBalance = 5,300,000`, `closingCashBalance = 6,150,000`, `totalSavingsBalance = 1,000,000`, `activeLoanCount = 1`, `totalLoanReceivable = 1,400,000`, `totalStoreCreditReceivable = 300,000`, `inventoryValuation = 1,500,000`, `monthlyNetShu = 570,000`, `ytdNetShu = 610,000`). Includes `m-resigned` with `balance: 999999` and zero txs (must stay excluded).
- Test 2 (`:297-354`): `'upserts monthly closing archive and records audit log'` — **Lines 347-353 explicitly assert `expect(mockInsertAuditLog).toHaveBeenCalledWith(...)`**. Must be updated in Phase 98 to assert `audit_logs` is **never** written (`expect(mockInsertAuditLog).not.toHaveBeenCalled()` and no `supabase.from('audit_logs')` calls).
- Test 3 (`:356-369`): `getMonthlyClosingsByYear` sorts months ascending `[10, 11]`.

---

## 4. ExcelJS & jsPDF Conventions

### 4.1 Verified Dependencies (`package.json:28-40`)
- `exceljs`: `^4.4.0` (`package.json:31`)
- `jspdf`: `^4.2.1` (`package.json:33`)
- `jspdf-autotable`: `^5.0.8` (`package.json:34`)

### 4.2 ExcelJS Exporter Conventions
Inspected `src/services/memberExporter.ts:1-75,420-536` and `src/utils/failedDebitExcelHelper.ts:70-145`:
- **Dynamic import preferred for bundle splitting:** `const ExcelJS = (await import('exceljs')).default;` with `import type ExcelJSType from 'exceljs';` (`failedDebitExcelHelper.ts:2,126`) — avoids bloating the main bundle (unlike static import in `memberExporter.ts:1`).
- **Browser download pattern (`failedDebitExcelHelper.ts:70-84`, `memberExporter.ts:46-66`):**
  - Guard `if (typeof window === 'undefined' || typeof document === 'undefined') return;` (keeps Vitest Node tests safe when `autoSave = false` or in SSR).
  - `const buffer = await wb.xlsx.writeBuffer();`
  - `new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })` -> `URL.createObjectURL` -> hidden `<a download={filename}>` -> `.click()` -> `URL.revokeObjectURL`.
  - Support `autoSave = true` option and return `Promise<ExcelJSType.Workbook>` so unit tests can inspect worksheets, cells, formulas, and totals directly without DOM download!
- **Styling conventions:**
  - Header fill `FF0F172A` (`failedDebitExcelHelper.ts:93`) or `FF334155` (`memberExporter.ts:447`), white bold `Calibri 10pt`, row height `24`, centered with `wrapText: true`.
  - Data rows: `Calibri 9-10pt`, light border `FFE2E8F0`, currency number format `'#,##0'` (or `'"Rp "#,##0'`), right-aligned numerics, center-aligned codes/NRP/status, left-aligned names.
  - Multi-sheet workbook for `src/utils/monthlyClosingExcelExporter.ts`:
    - Sheet 1: `Ringkasan Neraca & SHU` (kop koperasi, periode, status, neraca kas/simpanan/piutang/persediaan, kinerja usaha Bulanan vs YTD, notulensi rapat).
    - Sheet 2: `Rincian Per Anggota` (freeze header row `views: [{ state: 'frozen', ySplit: headerRowIdx, showGridLines: true }]`, columns for NRP, Nama, Status, Simpanan Pokok/Wajib/Belanja/Lebaran/Total, Piutang Pinjaman, Piutang Bon Toko, Belanja YTD, Margin YTD, plus bold `TOTAL SELURUH ANGGOTA` summary row matching Sheet 1).

### 4.3 jsPDF & `jspdf-autotable` Conventions
Inspected `src/utils/monthlyClosingPdfExporter.ts:1-289` and `src/utils/yearEndClosingPdfExporter.ts:400-552`:
- **Current `monthlyClosingPdfExporter.ts`:**
  - Portrait A4 (`orientation: 'portrait', unit: 'mm', format: 'a4'`, `:40-44`), `margin = 14`.
  - Page 1 contains Kop Surat (`:56-71`), Judul Berita Acara & metadata (`:73-119`), Tabel I Neraca (`:121-175`), Tabel II Kinerja Bulanan vs YTD (`:179-229`), Bagian III Catatan Evaluasi (`:233-265`), and 3-column signature block (`:267-281`).
  - Output filename: ``Berita-Acara-Rekap-Bulanan-${snapshot.fiscalYear}-${mm}.pdf`` (`:285`).
  - Has **no** page footer currently.
- **Page orientation for 11-column Appendix (Page 2+):**
  - `jspdf@4.2.1` natively supports mixed-orientation pages via `doc.addPage('a4', 'landscape')` (`node_modules/jspdf/types/index.d.ts:759-762`).
  - **Recommendation:** Keep Page 1 intact in A4 Portrait (210 × 297 mm) and start the 11-column Appendix (*Lampiran — Daftar Rincian Posisi Keuangan per Anggota*) on Page 2 using `doc.addPage('a4', 'landscape')` (297 × 210 mm, usable width ~273 mm with 12 mm margins, vs only 182 mm in portrait where 11 columns average 16.5 mm and clip currency figures).
  - Configure `autoTable` with `showHead: 'everyPage'`, `showFoot: 'lastPage'` (matching `yearEndClosingPdfExporter.ts:492`), `margin: { left: 12, right: 12, top: 16, bottom: 16 }`, `headStyles: { fillColor: [15, 30, 54], textColor: 255, fontSize: 7.5 }`, `bodyStyles: { fontSize: 7.2 }`, and bold `foot` row `TOTAL` whose sums equal Page 1's `savingsPokok`, `savingsWajib`, `savingsBelanja`, `savingsLebaran`, `totalSavingsBalance`, `totalLoanReceivable`, `totalStoreCreditReceivable` 100%.
- **CRITICAL Mixed-Orientation Footer Caveat (`Halaman X dari Y`):**
  - In `yearEndClosingPdfExporter.ts:523-544`, `pageWidth`/`pageHeight` are read once at the top because all pages are portrait.
  - When Page 1 is portrait and Page 2+ are landscape, the footer loop **MUST** call `doc.internal.pageSize.getWidth()` and `doc.internal.pageSize.getHeight()` **inside** the loop after `doc.setPage(p)` — otherwise landscape pages will draw the footer off-page at `y = 290mm`!
- **All callers of `exportMonthlyClosingPdf` that must pass `memberSummaries`:**
  1. `src/pages/admin/MonthlyClosing.tsx:224-242` (`handlePrintCurrentPdf`)
  2. `src/pages/admin/MonthlyClosing.tsx:244-269` (`handleDownloadRowPdf`)
  3. `src/pages/admin/TutupBuku.tsx:281-304` (`handleDownloadMonthlyArchivePdf`)

---

## 5. `LaporanKeuangan` Integration (`src/pages/admin/laporan-keuangan/index.tsx`)

### 5.1 Date-Range Filter State & Fetching Flow
- State declared in `LaporanKeuanganContent` (`src/pages/admin/laporan-keuangan/index.tsx:1997-2006`):
  - `startDate` (`defaultStartDate = initialStartDate || startOfMonth`, i.e., `YYYY-MM-01`), `endDate`, `unit`.
  - Date inputs rendered in Filter Toolbar (`:2634-2668`) with presets (`Hari Ini`, `Bulan Ini`, `Tahun 2026` at `:2438-2448,2656-2666`).
- `fetchData` (`:2129-2152`) invokes `getCashFlowReport(startDate, endDate, unit)` + `getShuEstimation(startDate, endDate)` + `getOutstandingStoreCreditSummary()` + `getFiscalYearClosing(filteredFiscalYear)`.

### 5.2 Opening Cash Balance Calculation (`getCashFlowReport`)
- Located at `src/pages/admin/laporan-keuangan/index.tsx:834-1005`.
- Currently (`:860-865`):
  ```ts
  const startBoundaryIso = buildStartDateBoundaryIso(startDate);
  const [priorCfRows, priorSalesRows] = await Promise.all([
    fetchPriorCashFlowRows(startBoundaryIso),
    fetchPriorSalesRows(startBoundaryIso),
  ]);
  const openingBalance = computeOpeningBalanceFromRows(priorCfRows, priorSalesRows);
  ```
- **Carry-Forward Integration Point:**
  - When `startDate` matches `/^(\d{4})-(\d{2})-01$/` (1st day of month `M` of year `Y`):
    - Compute previous period `(prevYear, prevMonth) = M === 1 ? (Y - 1, 12) : (Y, M - 1)`.
    - Query `monthly_closings` for `(fiscal_year = prevYear, period_month = prevMonth)`.
    - If an approved `monthly_closings` row is found: use `Number(row.closing_cash_balance)` directly as `openingBalance` (skipping the expensive `fetchPriorCashFlowRows` + `fetchPriorSalesRows` full historical scan!) and attach metadata to `CashFlowData` (`:70-77`), e.g.:
      ```ts
      openingBalanceSource?: 'monthly_closing' | 'live_scan';
      openingBalanceArchive?: { fiscalYear: number; periodMonth: number; cutoffDate: string } | null;
      ```
    - If no archive row exists (or table/mock unavailable): seamlessly fall back to `fetchPriorCashFlowRows` + `fetchPriorSalesRows` + `computeOpeningBalanceFromRows`.
- **UI Sync Badge Integration Points:**
  - In KPI card "Saldo Kas Bersih Brankas" (`:2785-2808`), right beside/below `data-testid="vault-opening-balance-subtext"` (`:2797-2802`, `"Saldo awal s/d {formattedStartDate}: {formatRp(openingCashBalance)}"`), display a subtle emerald sync badge (e.g., `Tersinkron Arsip {Bulan M-1} {Tahun}`) when `cashFlowData?.openingBalanceSource === 'monthly_closing'`.
  - Optionally also show a compact badge on the `SALDO-AWAL` opening row in the cash flow ledger table (`:3164-3197`, `data-testid="cashflow-opening-balance-row"`).
- **CRITICAL Test Compatibility Warning (`index.test.tsx:2893-2897`):**
  - Existing mock `createStatefulMockFrom` in `src/pages/admin/laporan-keuangan/index.test.tsx:2893-2897` returns `{ select: vi.fn().mockReturnValue({ range: vi.fn().mockResolvedValue({ data: [], error: null }) }) }` for unrecognized tables like `monthly_closings` — **without `.eq()`, `.single()`, or `.maybeSingle()`**!
  - Therefore, the `monthly_closings` lookup helper in `getCashFlowReport` **MUST** guard `typeof q?.eq === 'function'` (or use `fetchAllPaginatedSafe` and filter in-memory if `.eq` is absent) and wrap in `try/catch` returning `null` so all existing tests in `index.test.tsx` (5,551 lines) remain 100% green without requiring mock edits!

---

## 6. `TutupBuku` & `yearEndClosingService` Integration

### 6.1 Current Jasa Modal & Jasa Usaha Calculation (`src/services/yearEndClosingService.ts`)
- Core preview computation lives in `computeYearEndPreview(fiscalYear, overrideSettings?)` (`src/services/yearEndClosingService.ts:929-1449`):
  - **Active members (`:1148-1169`):** filters `anggota` to `status === 'aktif' && membership_status === 'ACTIVE'`.
  - **Jasa Modal (`totalSavingsContribution`, `:1171-1228`):** sums net `deposit_transactions` (`deposit` minus `withdrawal`/`termination`) up to `yearEndDate` per active member (fallback `md.balance` when no txs).
  - **POS Shopping (`memberPosSalesMap`, `:1241-1250`):** sums `sales.total_amount` for completed sales in `[yearStartDate..yearEndDate]` per `member_id`.
  - **Loan Margin & Loan Repayments (`memberMarginMap` & `memberLoanRepaymentMap`, `:1300-1371`):**
    - Excludes `SALDO_AWAL` and `TOPUP_COMPENSATION` repayments.
    - `memberLoanRepaymentMap` sums `amount_paid`; `memberMarginMap` sums realized `margin_portion` (via explicit `r.margin_portion` or `calculateRepaymentPortions`).
  - **Jasa Usaha (`totalTransactionContribution`, `:1388-1402`):**
    ```ts
    const borrowerContribution =
      totalLoanRepaymentsInYear > 0
        ? memberLoanRepaymentMap.get(mId) || 0
        : (memberPosSalesMap.get(mId) || 0) + (memberMarginMap.get(mId) || 0);
    ```
  - **Proportional SHU split (`distributeMemberShuRows`, `:389-456`):**
    - `jasaModalAmount = round((member.totalSavingsContribution / totalAllMembersSavings) * jasaModalPool)` (where `jasaModalPool = memberDepositorPool`, `:381`).
    - `jasaUsahaAmount = round((member.totalTransactionContribution / totalAllMembersTransactions) * jasaUsahaPool)` (where `jasaUsahaPool = memberBorrowerPool`, `:380`).
    - Rounding residual absorbed on the highest-SHU member (`:440-448`).

### 6.2 Snapshot Integration from `monthly_member_summaries` (Latest Approved Month)
- **Lookup Logic:**
  - When `computeYearEndPreview(fiscalYear, ...)` runs for an **open** (`!isClosed`) fiscal year:
    1. Fetch approved `monthly_closings` for `fiscalYear` (or query `monthly_member_summaries` directly for `fiscal_year = fiscalYear`). Select **month `12` (Desember) if approved**, else the **latest approved `period_month`** for `fiscalYear` (matching `TutupBuku.tsx:264-271`'s `referenceArchive` logic!).
    2. Fetch `monthly_member_summaries` for `(fiscalYear, refMonth)` via `getMonthlyMemberSummaries(fiscalYear, refMonth)`.
    3. **If non-empty snapshot rows exist:**
       - Filter to active members (`member_status === 'ACTIVE'`, excluding `RESIGNED` rows so resigned members never receive RAT SHU — preserving `yearEndClosingService.test.ts:323,371`).
       - Map each member's:
         - `totalSavingsContribution = Number(row.closing_savings_total || 0)` (Jasa Modal)
         - `totalTransactionContribution = Number(row.ytd_shopping || 0) + Number(row.ytd_loan_margin || 0)` (Jasa Usaha, per `.gsd/ROADMAP.md:1741`)
       - Also record optional provenance metadata on `YearEndClosingPreview` (`src/services/yearEndClosingService.ts:110-143`), e.g.:
         ```ts
         memberSnapshotSource?: {
           source: 'monthly_member_summaries' | 'live_recalculation';
           fiscalYear?: number;
           periodMonth?: number;
           cutoffDate?: string;
         };
         ```
       - Update `closingMemberSavings` consistency or keep live real-accounts reconciliation intact (note: if `refMonth < 12`, live real accounts still reflect latest state up to Dec 31, while `memberSnapshotSource` clearly indicates which approved monthly snapshot supplied the member SHU contribution basis — or use snapshot when `refMonth === 12` / latest approved month and display a clear indicator badge!).
    4. **Fallback (when `monthly_member_summaries` is empty or missing):**
       - Execute the exact existing live calculation (`:1148-1402`) untouched. Because `yearEndClosingService.test.ts:221-373` returns `{ data: [], error: null }` for unmocked tables, all existing unit tests remain 100% green.
- **Note on Jasa Usaha formula nuance:** Notice the existing fallback (`yearEndClosingService.ts:1390-1393`) switches to `memberLoanRepaymentMap` when `totalLoanRepaymentsInYear > 0`, whereas Phase 98 Roadmap (`ROADMAP.md:1741`) explicitly specifies `ytd_shopping + ytd_loan_margin` from `monthly_member_summaries` for Jasa Usaha. Planners should be aware of this deliberate difference when `monthly_member_summaries` is active vs when falling back to live calculation (and consider whether `TutupBuku` UI should clearly display the source badge `"Basis SHU dari Snapshot {Bulan} {Tahun} (Simpanan + Belanja & Margin YTD)"` in the header of the *Rincian Pembagian SHU per Anggota Aktif* section at `src/pages/admin/TutupBuku.tsx:1515-1525`).
- **`TutupBuku.tsx` PDF Export Caller:**
  - `TutupBuku.tsx:281-304` (`handleDownloadMonthlyArchivePdf`) calls `exportMonthlyClosingPdf({ snapshot, record: rec, profile, autoSave: true })`. Update it to also pass `memberSummaries` so monthly archive PDFs downloaded from `/admin/tutup-buku` include the Page 2+ member attachment!

---

## 7. Explicit Unknowns & Planner Decisions Needed

1. **Pre-Phase-98 Archived Rows in Production `monthly_closings`:** We cannot inspect live Supabase production data from the worktree. Existing rows saved before Phase 98 will have `0` in the 6 newly added columns (`monthly_opname_impact`, `ytd_revenue`, `ytd_cogs`, `ytd_financing_margin`, `ytd_opname_impact`, `ytd_opex`) and will have **0 rows** in `monthly_member_summaries`. **Mitigation:** Build automatic fallback/detection in `calculateMonthlySnapshot` so that if `M-1` exists in `monthly_closings` but lacks `monthly_member_summaries` (or has zeroed legacy YTD columns while `ytd_net_shu !== 0`), it falls back to computing opening balances cleanly rather than rolling forward from `0`.
2. **Partial-Year Snapshot Usage in `TutupBuku` (`refMonth < 12`):** When only months `1..10` are approved and the user opens `/admin/tutup-buku` in December (with live transactions in Nov–Dec), using October's `monthly_member_summaries` for Jasa Modal / Jasa Usaha vs live data could differ from Dec 31 balances until Nov–Dec are archived. The planner should decide whether `computeYearEndPreview` always uses the latest approved month (`Dec` or latest `period_month` with a clear UI badge showing the snapshot month) or highlights any delta vs `closingMemberSavings` (similar to `archiveCashDiff` at `TutupBuku.tsx:273-279`).
3. **11 Exact Columns for PDF Appendix Page 2+:** `.gsd/ROADMAP.md:1740` specifies 11 columns for the PDF attachment (`Daftar Rincian Posisi Keuangan per Anggota`). Recommended 11 columns matching all member balance sheet & SHU fields:
   1. `No`
   2. `NRP`
   3. `Nama Anggota`
   4. `Status` (`Aktif` / `Keluar`)
   5. `Simp. Pokok`
   6. `Simp. Wajib`
   7. `Simp. Belanja`
   8. `Simp. Lebaran`
   9. `Total Simpanan`
   10. `Sisa Pinjaman`
   11. `Sisa Bon Toko`
   (With `Belanja YTD` & `Margin Angs. YTD` additionally included in the Excel Sheet 2 `Rincian Per Anggota`, or confirm exact 11-column mapping during planning.)
