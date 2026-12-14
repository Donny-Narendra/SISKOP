# Phase 118 Research — Cutover Mesin 3 (`flexible_credits` / Piutang Bergulir)

> **Scope & Mode:** Level 3 Brownfield Cutover Research (Architecturally significant: replaces legacy `store_credit_*`, `failed_debits*`, and Phase 117 temporary Mesin 1 `BAYAR_SENDIRI` handling with single-row-per-cycle `flexible_credits`).
> **Authoritative Sources:** `.gsd/phases/118/PHASE-BRIEF.md`, `.gsd/THREE_ENGINE_ROADMAP.md` (Fase 4), `.gsd/phases/117/RESEARCH.md`, `.gsd/phases/116/RESEARCH.md`, `.gsd/phases/117/E2E-REPORT.md`, `PROJECT_RULES.md`.
> **Local D1 Baseline Observed (`siskop-db --local`):** `flexible_credits=0`, `store_credit_installment_plans=0`, `store_credit_schedules=0`, `store_credit_payments=0`, `failed_debits=0`, `failed_debit_transactions=0`, credit `sales=0`. Local `loan_types` rows: `BSSIPA` (`Bayar Sendiri`, `GOODS_MARKUP`, 100m), `BSTOKO` (`Bon Barang`, `CASH_ZERO_INTEREST`, 12m), `PEMBIAYAAN_BARANG` (`Pembiayaan Barang (Markup Margin)`, `GOODS_MARKUP`, 200m), `GAJISIPA` (`Pinjaman Reguler`, `GOODS_MARKUP`, 200m), `GAJITOKO` (`Pinjaman Toko`, `CASH_ZERO_INTEREST`, 100m). `BAYAR_SENDIRI` is NOT a row in `loan_types`.

---

## Q1. Current State of `src/shared/engines/flexibleCreditEngine.ts` + Tests & Gaps vs Brief

### Implemented State
- **Engine file:** `src/shared/engines/flexibleCreditEngine.ts` (412 lines)
- **Unit test file:** `src/shared/engines/flexibleCreditEngine.test.ts` (174 lines, 3 unit tests covering cycle creation + addition + overdue override rejection/approval, free-amount installment + cycle closure, and installment cancellation shifting `monthly_summary` & `yearly_summary`).
- **Exported Types (`src/shared/engines/flexibleCreditEngine.ts:17-109`):**
  - `FlexibleCreditType = 'BON_TOKO' | 'DANA_TALANGAN' | 'BAYAR_SENDIRI' | 'SISA_KLIRING'` (`:17-21`)
  - `FlexibleCreditAdditionEntry` (`:23-35`): `{ date: string; period: string; amount: number; due_date: string; ref?: string; notes?: string; overdue_override?: boolean; prev_due?: string; new_due?: string; approved_by?: string; reason?: string }`
  - `FlexibleCreditInstallmentEntry` (`:37-46`): `{ installment_number: number; date: string; period: string; amount: number; balance_after: number; method?: string; ref?: string; notes?: string }`
  - `FlexibleCreditMonthlySummaryBucket` & `FlexibleCreditYearlySummaryBucket` (`:48-58`): `{ added: number; paid: number; end_bal: number }`
  - `FlexibleCreditEngineState` (`:60-78`): `{ id, member_id, credit_type, opened_date, last_addition_date, due_date, total_principal_accumulated, total_paid, remaining_balance, addition_count, installment_count, status: 'ACTIVE' | 'PAID', closed_at: string | null, additions, installments, monthly_summary, yearly_summary }`
  - Input interfaces: `CreateFlexibleCreditInput` (`:80-89`), `AddFlexibleCreditInput` (`:91-101`), `ApplyFlexibleCreditInstallmentInput` (`:103-109`).
- **Exported Functions:**
  - `rebuildFlexibleCreditSummaries(credit)` (`:127-230`): sorts `additions` by `date` and `installments` by `(date, installment_number)`, merges `ADD` and `PAY` timeline (`ADD` precedes `PAY` on the same date at `:155`), re-numbers `installment_number = i + 1` and recalculates `balance_after`, constructs `monthly_summary` & `yearly_summary` running end balances, derives `status = remainingBalance === 0 ? 'PAID' : 'ACTIVE'`, and sets `closed_at = status === 'PAID' ? (credit.closed_at ?? latestInstallment?.date ?? null) : null`.
  - `createFlexibleCreditCycle(input)` (`:235-270`): validates positive integer `amount` and `YYYY-MM-DD` dates, creates initial addition entry, and runs `rebuildFlexibleCreditSummaries`. Note: **does NOT reject `SISA_KLIRING`** (Phase 119 Kliring will create `SISA_KLIRING` cycles).
  - `addFlexibleCreditAmount(credit, input)` (`:277-331`):
    - Explicitly rejects `credit.credit_type === 'SISA_KLIRING'` (`:281-285`).
    - Explicitly rejects `credit.status !== 'ACTIVE'` (`:286-290`).
    - Checks overdue condition: `const isOverdue = input.transactionDate > credit.due_date && credit.remaining_balance > 0` (`:295`).
    - Requires non-empty `overdueOverride.approvedBy` and `reason` when `isOverdue` is true (`:298-313`), storing `overdue_override: true`, `prev_due`, `new_due`, `approved_by`, `reason` on the new `FlexibleCreditAdditionEntry`.
    - Updates `due_date: input.dueDate` and `last_addition_date: input.transactionDate`.
  - `applyFlexibleCreditInstallment(credit, input)` (`:337-382`): validates `ACTIVE`, `remaining_balance > 0`, and `amount <= remaining_balance`, appends installment (`balance_after` computed by rebuild), sets `closed_at: nextBalance === 0 ? input.transactionDate : null`, returns `{ nextState, installmentNumber, isCycleClosed }`.
  - `cancelFlexibleCreditInstallment(credit, installmentNumber)` (`:387-412`): finds installment by `installment_number === installmentNumber`, removes it, resets `status: 'ACTIVE', closed_at: null`, and calls `rebuildFlexibleCreditSummaries` (which shifts subsequent `installment_number`, `balance_after`, `monthly_summary`, and `yearly_summary`), returning `{ nextState, cancelledInstallment }`.

### Gaps vs Phase 118 Brief
1. **Missing JSON Parsers & DB Row Hydrator:** Unlike Mesin 2 (`src/shared/engines/depositSummaryEngine.ts:87`) and Mesin 1 (`src/shared/engines/loanScheduleEngine.ts`), `flexibleCreditEngine.ts` does not yet export safe JSON parser helpers (`parseFlexibleCreditAdditionsJson`, `parseFlexibleCreditInstallmentsJson`, `parseFlexibleCreditMonthlySummaryJson`, `parseFlexibleCreditYearlySummaryJson`) or `hydrateFlexibleCreditStateFromRow(row)` for backend `flexibleCreditEngineD1.ts` and frontend `masterSyncCache.ts`.
2. **Entry Metadata Shape & Overdue Helper:** `PHASE-BRIEF.md` illustrates compact keys (`seq, dt, amt, prev_rem, new_rem, due, ref` / `dt, amt, rem_after, m, ref`), whereas Phase 115's engine & `scripts/backfill-three-engines.mjs` use verbose keys (`date, period, amount, due_date, ref, notes, overdue_override, prev_due, new_due, approved_by, reason` and `installment_number, date, period, amount, balance_after, method, ref, notes`). Keep Phase 115 canonical keys so existing unit tests and backfill remain valid, and enrich `FlexibleCreditAdditionEntry` optionally with `seq`, `prev_rem`, `new_rem` (plus export `isFlexibleCreditOverdue(credit, transactionDate)` helper so API/UI share one exact comparison `transactionDate > credit.due_date && credit.remaining_balance > 0`).
3. **`SISA_KLIRING` Creation Guard at API Layer:** Because `createFlexibleCreditCycle` permits `SISA_KLIRING` for Phase 119, `POST /api/flexible-credits` (and any adapter) MUST reject `credit_type === 'SISA_KLIRING'` with `400` on new cycle creation as well as additions.
4. **Installment Cancellation Lookup & `note_adjustment`:** `cancelFlexibleCreditInstallment` currently only accepts `installmentNumber: number` (`:389`). Add a convenience helper `cancelFlexibleCreditInstallmentByRefOrNumber` so reversal/audit flows can cancel by `ref` or `installment_number`. Also, legacy `failed_debits` allows zero-amount `note_adjustment` transactions — pure engine properly rejects `amount <= 0`, so `failed-debits` compatibility adapter must handle `note_adjustment` (`amount === 0`) without mutating principal/installments (or reject/record as metadata note only).

---

## Q2. `flexible_credits` Schema in Migrations & `sync_versions`

- **Schema (`migrations/0017_three_engine_schema_expand.sql:73-105`):**
  - Table `flexible_credits` (`:75-97`):
    - `id TEXT PRIMARY KEY`
    - `member_id TEXT NOT NULL REFERENCES anggota(id) ON DELETE CASCADE`
    - `credit_type TEXT NOT NULL CHECK (credit_type IN ('BON_TOKO', 'DANA_TALANGAN', 'BAYAR_SENDIRI', 'SISA_KLIRING'))`
    - `opened_date TEXT NOT NULL`
    - `last_addition_date TEXT NOT NULL`
    - `due_date TEXT NOT NULL`
    - `total_principal_accumulated INTEGER NOT NULL DEFAULT 0`
    - `total_paid INTEGER NOT NULL DEFAULT 0`
    - `remaining_balance INTEGER NOT NULL DEFAULT 0`
    - `addition_count INTEGER NOT NULL DEFAULT 1`
    - `installment_count INTEGER NOT NULL DEFAULT 0`
    - `status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'PAID'))`
    - `closed_at TEXT`
    - `additions_json TEXT NOT NULL DEFAULT '[]'`
    - `installments_json TEXT NOT NULL DEFAULT '[]'`
    - `monthly_summary_json TEXT NOT NULL DEFAULT '{}'`
    - `yearly_summary_json TEXT NOT NULL DEFAULT '{}'`
    - `created_at TEXT DEFAULT (datetime('now'))`
    - `updated_at TEXT DEFAULT (datetime('now'))`
  - **Unique Partial Index (`0017:99-101`):** `uq_flexible_credits_active ON flexible_credits (member_id, credit_type) WHERE status = 'ACTIVE'`.
    - *Critical behavioral invariant:* Only ONE `ACTIVE` cycle can exist per `(member_id, credit_type)` at any moment. Therefore:
      1. Opening/adding credit when an `ACTIVE` row already exists for `(member_id, credit_type)` MUST accumulate onto the existing row (`UPDATE`) rather than `INSERT`.
      2. Cancelling an installment on a `PAID` cycle (which restores `status = 'ACTIVE'`) MUST check whether another `ACTIVE` row of the same `(member_id, credit_type)` already exists and fail cleanly with `409 Conflict` (mirroring Phase 117 Top-Up cancel guard) rather than letting SQLite throw a raw `SQLITE_CONSTRAINT` error.
  - **Secondary Index (`0017:103-104`):** `idx_flexible_credits_status_due ON flexible_credits (status, due_date)`.
- **`sync_versions` Seed & Backend Whitelist:**
  - `0017_three_engine_schema_expand.sql:139` seeds `('flexible_credits', 1)` into `sync_versions`.
  - `functions/lib/syncVersion.ts:14,24` already includes `'flexible_credits'` in `SyncMasterTable` and `ALLOWED_SYNC_TABLES`.
  - Existing tests already cover `'flexible_credits'`: `functions/lib/syncVersion.test.ts:64,74,93` and `functions/api/sync/versions.test.ts:123,146,156,168`.
- **Extra Local Migration Needed?** **No.** All required columns, `CHECK` constraints, `uq_flexible_credits_active`, `idx_flexible_credits_status_due`, and `sync_versions` seed already exist in `0017_three_engine_schema_expand.sql` and are applied in local D1.

---

## Q3. Legacy Tables, Endpoints, Request/Response Contracts & All Backend Readers/Writers

### Legacy Tables (`migrations/0003_pos_cashflow_closing.sql:296-356, 377-419`)
1. `store_credit_installment_plans` (`0003:296-312`) — `id, member_id, initial_amount, added_amount, total_principal, tenor_months, monthly_installment, paid_amount, remaining_amount, status ('active'|'settled'|'rolled_over'), start_period, next_due_period, created_at, updated_at`
2. `store_credit_schedules` (`0003:318-334`) — `id, plan_id, member_id, period, due_date, installment_number, expected_amount, paid_amount, remaining_amount, status ('unpaid'|'partial'|'paid'|'rolled_over'), paid_at, payment_ref, created_at, updated_at`
3. `store_credit_payments` (`0003:339-356`) — `id, receipt_number, member_id, plan_id, schedule_id, payment_date, payment_method, amount, source_type ('cash'|'transfer'|'salary_import'|'pos_settle'|'manual'), notes, cash_flow_id, created_at`
4. `failed_debits` (`0003:377-395`) — `id, member_id, member_name, member_nip, member_satker, original_principal, total_added, total_principal, total_paid, remaining_balance, periods_missed, period_history_json, status ('active'|'paid'), last_transaction_date, created_at, updated_at`
5. `failed_debit_transactions` (`0003:400-419`) — `id, failed_debit_id, member_id, transaction_type ('initial'|'addition'|'payment'|'note_adjustment'), amount, balance_before, balance_after, period, transaction_date, payment_method, receipt_number, cash_flow_id, notes, created_at`

### Primary Legacy Endpoints & Contracts Used by Frontend
1. **`functions/api/store-credit/index.ts` (728 lines):**
   - `GET ?mode=member-financials&member_id=...` (`:333-340`): returns `{ belanjaBalance, cicilanBulanIni, simpananRutin, bonBerjalan, thpSafetyThreshold, remainingCreditLimit }`. Cutover must read `BON_TOKO` `remaining_balance` (plus due/overdue metadata if extended) from `flexible_credits` (`bonBerjalan`) and Mesin 1/2 reads for loans/simpanan.
   - `GET ?mode=member-summary&member_id=...` (`:181-229, 346-353`): returns `{ unpaidBalance, activePlan, existingTenor, existingMonthlyInstallment }`. Must synthesize active `BON_TOKO` `flexible_credits` row into compatible `unpaidBalance` & `activePlan` metadata (`due_date`, `is_overdue`, `remaining_balance`) without querying legacy `store_credit_installment_plans` for writes/current cycle.
   - Default `GET` (`:718-727`): returns `{ summary, ledger, plans, schedules, totalItems }`. Used by `BukuBesarBonToko` & `salaryImportService.exportPayrollBillingBySatkerExcel`. Must source `summary`, `ledger`, and `plans` from `flexible_credits` (`credit_type = 'BON_TOKO'`).
2. **`functions/api/store-credit/payments.ts` (1197 lines):**
   - `POST` actions: `'pay_schedule'`, `'settle'`, `'settle_full'`, `'batch_salary_import'`.
   - Currently writes legacy `store_credit_payments`, `store_credit_schedules`, `store_credit_installment_plans`, writes `cash_flow` (`category: 'Pelunasan Bon Toko'`), and calls `writeAuditLog` at `:474`, `:813`, `:1155`.
   - Cutover: convert into thin compatibility adapter calling `flexibleCreditEngineD1` (`applyFlexibleCreditInstallment` on `credit_type = 'BON_TOKO'`, `cash_flow` upsert with `'Pelunasan Bon Toko'`, `bumpSyncVersionStmt(db, 'flexible_credits')`, zero `audit_logs`, zero writes to `store_credit_*`).
3. **`functions/api/failed-debits/index.ts` (1210 lines):**
   - `GET` (`:377-387`): returns `{ records, transactions, history, summary }`. Supports `?status=active` (used by `salaryImportService`).
   - `POST` `action = 'record'` (`:1023, 1164`): creates initial or tops up `failed_debits`, returns `{ record, transaction, mode, cashFlowRecorded }`. Calls `writeAuditLog` at `:1001`, `:1148`.
   - `POST` `action = 'batch_import'` (`:837`): returns `{ successCount, failedCount, errors }`.
   - `DELETE` (`:1195`): resets all failed debits & calls `writeAuditLog`.
   - Cutover: adapter reads/writes `flexible_credits` (`credit_type = 'DANA_TALANGAN'`), handles `due_date` + overdue Admin override when topping up overdue `DANA_TALANGAN`, writes consolidated `cash_flow` `'TALANGAN_GAGAL_DEBET'` (`cash_out`), bumps `sync_versions('flexible_credits')`, removes all `writeAuditLog` calls, and maps `flexible_credits` rows + `additions_json`/`installments_json` back into `{ records, transactions, history, summary }` shape so legacy callers (`FailedDebitService`, `salaryImportService`) keep functioning cleanly. Note `note_adjustment` (`amount === 0`): reject or store note metadata without principal change.
4. **`functions/api/failed-debits/payments.ts` (454 lines):**
   - `POST` (`failedDebitId, amount, paymentMethod, periodAllocations, ...`) -> returns `{ record, transaction, transactions, receiptNumber, isPaidOff, cashFlowRecorded }` (`:446`). Calls `writeAuditLog` at `:424`.
   - Cutover: adapter applies free-amount installment onto `flexible_credits` (`DANA_TALANGAN`), writes `cash_flow` `'PELUNASAN_GAGAL_DEBET'` (`cash_in`), bumps `sync_versions('flexible_credits')`, zero `writeAuditLog`, zero legacy `failed_debits*` writes.
5. **`functions/api/pos/checkout.ts` (975 lines):**
   - Currently `paidCredit > 0` (`:393-493, 703-785`) reads/writes `store_credit_installment_plans`, `store_credit_schedules`, `store_credit_payments` using `store_credit_tenor`, and does NOT bump `sync_versions('flexible_credits')`.
   - Cutover requirements (per `PHASE-BRIEF.md`):
     - Require `credit_due_date` (`YYYY-MM-DD`) whenever `paid_credit > 0`.
     - If member has `ACTIVE` `BON_TOKO` row in `flexible_credits` and `transactionDate > due_date && remaining_balance > 0`, verify `admin_override_auth` (`{ email/identifier, password, reason }` via `verifyPassword` in `functions/lib/auth.ts:108-132`); if absent/invalid return `409 Conflict` with error code `OVERDUE_ADMIN_APPROVAL_REQUIRED`, `remaining_balance`, `due_date`, OR `403` on wrong admin password.
     - Create or accumulate `BON_TOKO` in `flexible_credits` (`addFlexibleCreditAmount`), **0 `cash_flow` entry for credit portion** (`paid_cash`/`paid_qris` still record cash/QRIS revenue normally), `bumpSyncVersionStmt(db, 'flexible_credits')`, zero writes to `store_credit_*`, zero `audit_logs`, and return fresh `flexible_credit` snapshot in checkout JSON response for instant frontend `patchCachedMasterData('flexible_credits', ...)`.
6. **`functions/api/audit-orphan/scan.ts`:**
   - Currently loads `store_credit_payments` (`:1355`), validates `PELUNASAN_BON_TOKO` (`:623-638`) against `store_credit_payments`, and exempts `TALANGAN_GAGAL_DEBET` / `PELUNASAN_GAGAL_DEBET` (`:183-184`). Does **NOT** query `flexible_credits` at all!
   - Must query `flexible_credits`, inspect `additions_json` (`ref` / `id`) and `installments_json` (`ref` / `id`), and recognize Mesin 3 `cash_flow` categories (`Pelunasan Bon Toko`, `TALANGAN_GAGAL_DEBET`, `PELUNASAN_GAGAL_DEBET`, `PENCAIRAN_BAYAR_SENDIRI`/`flexible_credit_disbursement`, `ANGSURAN_BAYAR_SENDIRI`/`flexible_credit_repayment`, `PELUNASAN_SISA_KLIRING`) so zero false orphans occur.
7. **`functions/lib/dashboardMetrics.ts` (623 lines):**
   - Currently does NOT query or store `store_credit_*`, `failed_debits`, or `flexible_credits` columns on `dashboard_metrics`. No change needed unless brief/dashboard explicitly requires a Mesin 3 column; verify `dashboard.ts` instead (see below).

### All Other Backend Readers / Writers of Legacy Tables (Exhaustive Scan)
- `functions/api/reports/financial.ts:507-556, 1132-1193` — reads `store_credit_payments`, `failed_debits` to calculate receivables & cash-basis adjustments.
- `functions/lib/fiscalMonthlySummary.ts:1194-1209` — reads `store_credit_payments`, `failed_debits` when materializing monthly/fiscal summaries.
- `functions/api/monthly-closing/preview.ts:840-895, 1261-1315` — reads `store_credit_payments`, `failed_debits`.
- `functions/api/year-end/index.ts:632, 994, 1572, 1825-1950` — reads `store_credit_payments`/`failed_debits` AND SHU offset (`:1853-1950`) writes directly to `store_credit_payments` / `store_credit_schedules` / `store_credit_installment_plans`.
- `functions/api/dashboard.ts:118-120, 319-328` — reads `store_credit_installment_plans` / `failed_debits` for outstanding dashboard totals.
- `functions/api/cash-flow/audit.ts:54-59, 761-816, 1518-1790, 2294` — reconciles cash flow vs `store_credit_payments`, `failed_debits`, `failed_debit_transactions`.
- `functions/api/cash-flow/[id].ts:34, 49-50` — lists system-linked categories (`Pelunasan Bon Toko`, `TALANGAN_GAGAL_DEBET`, `PELUNASAN_GAGAL_DEBET`, etc.).
- `functions/api/registers/next.ts:29-30` — compact register generator accepts `store_credit_payments` / `failed_debit_transactions` tables; must also support `flexible_credits` (or map payment refs cleanly).
- `functions/api/pos/settings.ts:450-457` — counts/checks store credit data before settings resets.
- `functions/api/cash-flow/index.ts:785-787` — cash flow deletion/validation references.
- `functions/api/system/reset.ts:17, 42-46, 76-80, 267-268` — truncates legacy + engine tables (ensure `flexible_credits` is included in factory reset if applicable, while keeping Phase 118 `--local` rules).

---

## Q4. `BAYAR_SENDIRI`: Current State in Mesin 1 vs Cutover to Mesin 3

- **Database Reality (`loan_types` in local D1):** Local D1 has `BSSIPA` (`name: "Bayar Sendiri"`, `financing_scheme: "GOODS_MARKUP"`, `max_duration_months: 100`), NOT `BAYAR_SENDIRI`. No migration defines `BAYAR_SENDIRI` in `loan_types`.
- **Current Phase 117 Mesin 1 Coupling:**
  - `functions/api/loans/index.ts:628`: allows creating a `loans` row when `loan_type === 'BAYAR_SENDIRI'` even without a matching `loan_types` row.
  - `src/services/loanService.ts:2024-2054`: special-cases `BAYAR_SENDIRI` in loan creation/preview helpers.
  - `src/pages/admin/PengajuanPinjaman.tsx:1003, 1087, 1464-1471`: explicitly handles `BAYAR_SENDIRI` inside the Mesin 1 Pengajuan Pinjaman flow.
  - Covered by unit tests: `functions/api/loans/engine1Loans.test.ts:188, 1355-1475, 2172`, `functions/api/loans/products.test.ts:260`, and `src/pages/admin/PengajuanPinjaman.test.tsx:1724`.
- **Required Changes to Route `BAYAR_SENDIRI` to Mesin 3:**
  1. **Backend `POST /api/loans` (`functions/api/loans/index.ts`):** Reject `loan_type === 'BAYAR_SENDIRI'` with `400 Bad Request` instructing callers to use Mesin 3 (`/api/flexible-credits`), removing the Phase 117 special-case carve-out (`:628`).
  2. **Frontend Service (`loanService.ts` & new `flexibleCreditService.ts`):** Remove Mesin 1 `BAYAR_SENDIRI` submission path from `loanService.ts:2024-2054` and route `BAYAR_SENDIRI` creation, top-up (accumulation onto `ACTIVE` `BAYAR_SENDIRI` cycle), overdue admin override, and `Angsuran ke-n` payment/cancel to `/api/flexible-credits/*`.
  3. **Frontend UI (`PengajuanPinjaman.tsx` &/or dedicated/unified tab):** When user selects `BAYAR_SENDIRI`, switch form into Mesin 3 flexible-credit mode: require manual `due_date`, display existing `ACTIVE` `BAYAR_SENDIRI` balance & accumulation preview (if any), trigger Admin Overdue Override dialog if overdue (`today > due_date && remaining_balance > 0`), call `POST /api/flexible-credits`, and expose `Angsuran ke-n` installment + cancel UI. Update `engine1Loans.test.ts` and `PengajuanPinjaman.test.tsx` accordingly.
  4. *(Open point flagged in Unknowns):* Keep `BSSIPA` intact in `loan_types` for existing Mesin 1 schema/tests, or verify during Wave 4 whether UI labels distinguish `BAYAR_SENDIRI (Piutang Bergulir - Mesin 3)` from `BSSIPA` so operators are never confused.

---

## Q5. Auth, Role Extraction & PBKDF2-SHA256 Password Verification

- **PBKDF2 Helper (`functions/lib/auth.ts:108-132`):**
  - `export async function verifyPassword(password: string, storedHash: string): Promise<boolean>`
  - Hash format: `pbkdf2_sha256$<iterations>$<saltHex>$<hashHex>` with `PBKDF2_ITERATIONS = 100_000`, `SHA-256`, `256`-bit key derivation, constant-time byte comparison.
- **Current User / Role Extraction (`functions/api/_middleware.ts:56-115` & `functions/lib/types.ts:8-18`):**
  - `_middleware.ts` reads `siskop_session` cookie, verifies HMAC/session + `users.active_session_id`, and assigns `context.data.user: AuthUser` at `:104-114`.
  - `AuthUser` fields (`types.ts:8-18`): `id, email, full_name, role: 'admin' | 'operator', is_active, can_access_pos, can_access_opname, opname_only, restrictions`.
- **`users` Table Columns (`migrations/0001_core_auth_settings.sql:5-20` + `0008_single_active_session.sql:3`):**
  - `id, email (UNIQUE), password_hash, full_name, role CHECK ('admin'|'operator'), is_active CHECK (0|1), can_access_pos, can_access_opname, opname_only_login, deactivated_at, deactivation_reason, last_login_at, active_session_id, created_at, updated_at`.
  - **Critical Pitfall:** `users` table has **NO `username` column** — only `email` (UNIQUE) and `full_name`! Therefore, the Overdue Admin Override modal (`SplitPaymentModal` / `GagalDebet` / `PengajuanPinjaman`) and backend helper `verifyOverdueAdminOverride(db, { email, password, reason })` MUST query `SELECT id, email, full_name, password_hash, role, is_active FROM users WHERE LOWER(email) = LOWER(?) AND is_active = 1 LIMIT 1` (labeling the field *"Email Admin"* in UI and accepting `email` in `admin_override_auth`, optionally allowing `username` alias in API input mapped to `email` lookup), check `user.role === 'admin'`, call `verifyPassword(password, user.password_hash)`, and **NEVER** issue a session cookie or alter `active_session_id`.

---

## Q6. Existing Engine & Sync Cache Patterns to Mirror

### Backend D1 Pattern (`functions/lib/depositEngineD1.ts:102-424` & `functions/lib/loanEngineD1.ts:180-529`)
Create `functions/lib/flexibleCreditEngineD1.ts` mirroring Engine 1 & 2 conventions:
1. **Hydration:** `hydrateFlexibleCreditFromRow(row)` parses JSON columns safely via `flexibleCreditEngine.ts` helpers.
2. **Dirty-Check Update & Insert:**
   - `buildInsertFlexibleCreditStmt(db, state, nowIso)` -> `INSERT INTO flexible_credits (...) VALUES (...)`.
   - `buildUpdateFlexibleCreditEngineStmt(db, prevRow, nextState, nowIso)` -> dirty-check `WHERE` comparing `remaining_balance`, `total_principal_accumulated`, `total_paid`, `due_date`, `status`, `addition_count`, `installment_count`, and optimistic lock `updated_at = ?` (zero no-op row writes per `PROJECT_RULES.md` Rule 1).
3. **Sync Version Bump:** `buildBumpFlexibleCreditsSyncStmt(db)` delegating to `bumpSyncVersionStmt(db, 'flexible_credits')` (`functions/lib/syncVersion.ts`).
4. **Consolidated `cash_flow` Helpers:** Reuse `prepareUpsertConsolidatedCashFlowStmt` and `prepareDecrementOrDeleteConsolidatedCashFlowStmt` directly from `functions/lib/depositEngineD1.ts:230-424` (paired with `getTodayJakartaIso`, `getEffectivePeriodDateIso`, `toIntRupiah`, `executeChunkedBatch` from `functions/lib/d1Helpers.ts`, and `buildMarkFiscalMonthDirtyStmt` from `functions/lib/fiscalMonthlySummary.ts`). **Zero `audit_logs` writes.**
5. **Overdue Admin Verification Helper:** `verifyOverdueAdminOverride(db, adminOverrideAuth)` inside `flexibleCreditEngineD1.ts` (using `verifyPassword` from `functions/lib/auth.ts:108-132`), returning `{ approvedBy: adminUser.full_name || adminUser.email, adminId: adminUser.id }` or typed HTTP `409` / `403` error.

### Frontend Sync Cache Pattern (`src/utils/masterSyncCache.ts:10-88, 545-649`)
1. Add `'flexible_credits'` to `SyncMasterTable` union and `MASTER_SYNC_TABLE_CONFIGS` (`endpoint: '/api/flexible-credits?scope=active'`, `extractArray: (p) => extractArrayPayload(p, ['credits', 'flexible_credits'])`).
2. Mirror `getSyncedActiveLoans` / `getRealtimeMemberLoans` (`src/services/loanService.ts:874-921`): expose `getSyncedActiveFlexibleCredits` and `getRealtimeMemberFlexibleCredits` in new `src/services/flexibleCreditService.ts`, using local `masterSyncCache` when `sync_versions.flexible_credits` matches, and bypassing cache (`?member_id=...&realtime=1`) inside transactional payment/POS/loan forms.
3. Mirror `posCheckoutService.ts:224-273` (`patchCachedMasterData`): after every `POST /api/pos/checkout` (when `paid_credit > 0`) or `/api/flexible-credits/*` mutation, patch the `'flexible_credits'` master cache directly in-memory from the returned fresh `flexible_credit` snapshot without triggering extra `/api/flexible-credits` GET reads or incrementing `sync_versions` from client.

---

## Q7. Frontend Inventory (Routes, Services, Pages, Modals & Tests)

- **Routes (`src/App.tsx:82-393`) & Sidebar (`src/components/layout/Sidebar.tsx:130-198`):**
  - `/admin/kasir` -> `POSPage` (`src/pages/pos/index.tsx`)
  - `/admin/buku-besar-bon-toko` -> `BukuBesarBonToko` (`src/pages/admin/BukuBesarBonToko.tsx`)
  - `/admin/gagal-debet` -> `GagalDebet` (`src/pages/admin/GagalDebet.tsx`)
  - `/admin/setoran` -> `TerimaSetoran` / `SetoranPage` (`src/services/setoranService.ts`)
  - `/admin/pengajuan-pinjaman` -> `PengajuanPinjaman` (`src/pages/admin/PengajuanPinjaman.tsx`)
  - `/admin/import-gaji` -> `SalaryImport` (`src/pages/admin/SalaryImport.tsx`, service: `src/services/salaryImportService.ts`)
  - `/admin/loan-matrix` -> `LoanMatrix`
  - `/admin/laporan-keuangan` -> `LaporanKeuangan`
- **Services & Tests Impacted:**
  1. `src/services/posCreditService.ts` (28 lines): `getMemberFinancials(memberId)` -> calls `/api/store-credit?mode=member-financials&member_id=...`. Expand returned type to expose `bonDueDate`, `isBonOverdue`, `activeFlexibleCredit` (or read `/api/flexible-credits?member_id=...&realtime=1`) for POS pre-flight overdue indicator.
  2. `src/services/posCheckoutService.ts` (372 lines) + `.test.ts` (778 lines): `processCheckout` calls `POST /api/pos/checkout`. Replace `storeCreditTenor` requirement with `creditDueDate` (plus optional `adminOverrideAuth?: { email: string; password: string; reason: string }`), add `patchFlexibleCreditCacheAfterPosCheckout(snapshot)` via `patchCachedMasterData('flexible_credits', ...)`, and preserve clean `409 OVERDUE_ADMIN_APPROVAL_REQUIRED` handling.
  3. `src/services/storeCreditLedgerService.ts` (1196 lines) + `.test.ts` (635 lines): `getStoreCreditSummary`, `getOutstandingStoreCreditSummary`, `getStoreCreditLedger`, `settleStoreCredit`, `getMemberActiveDebt`, `getMembersWithDebt`, `getMemberUnpaidStoreCreditSummary`, `getActiveStoreCreditPlans`, `payStoreCreditSchedule`, `getActiveStoreCreditByMember`, `applyStoreCreditShuOffset`, `exportStoreCreditBillingBySatkerExcel`. Refactor internals to consume `/api/flexible-credits` / adapted `/api/store-credit`, exposing `due_date`, `is_overdue`, `additions_json`, `installments_json` ("Angsuran ke-n"), and installment cancel.
  4. `src/services/failedDebitService.ts` (627 lines) + `.test.ts` (641 lines): `getAllFailedDebits`, `recordOrTopupFailedDebit`, `recordFailedDebitPayment`, `getFailedDebitHistory`, `getAllFailedDebitDataForExport`, `importFailedDebitsBatch`, `resetAllFailedDebitsData`. Extend `recordOrTopupFailedDebit` & batch import for `dueDate` + `adminOverrideAuth` on overdue top-up (`409` handling) and installment cancellation.
  5. `src/services/setoranService.ts` (1245 lines, `:80` currently covers `savings`, `pokok`, `loan` ONLY) + `.test.ts`: **Currently does NOT support `BON_TOKO`, `DANA_TALANGAN`, or `BAYAR_SENDIRI`.** Phase 118 requires `/admin/setoran` to show and accept installments for all three Mesin 3 types (`Angsuran ke-n` + real-time `?member_id=...&realtime=1` fetch + installment cancellation).
  6. `src/services/salaryImportService.ts` + `.test.ts`: `exportPayrollBillingBySatkerExcel` (`:883-889, 1062-1089`) fetches `/api/store-credit?plan_status=active` and `/api/failed-debits?status=active` to populate Bon Toko & Gagal Debet payroll deduction columns. Verify/update payroll import deduction mapping so Mesin 3 `remaining_balance` (full outstanding balance or overdue/active balance per satker rule) bills accurately and repayments update `flexible_credits`.
  7. `src/services/loanService.ts:2024-2054`: cut `BAYAR_SENDIRI` out of Mesin 1 loan flows and delegate to new `flexibleCreditService.ts`.
- **UI Pages & Modals:**
  - `src/pages/pos/index.tsx` (`handleCheckoutConfirm` `:753`, `executePosCheckoutWithRefresh` `:149`) + `SplitPaymentModal.tsx:750-902` + `MemberCreditBadge.tsx`: replace tenor selector (`1..N bulan`) with required **Manual `due_date` (`<input type="date">`)**, display existing active `BON_TOKO` accumulated balance + due date warning, and open React Admin Overdue Override dialog (Email Admin + Password + Alasan, zero native `prompt`) on `409 OVERDUE_ADMIN_APPROVAL_REQUIRED` (or pre-flight when `today > due_date`).
  - `src/pages/admin/BukuBesarBonToko.tsx` + `BayarBonModal.tsx` + `StoreCreditScheduleModal.tsx`: replace tenor schedule list with Mesin 3 `BON_TOKO` active/paid cycles, accumulation history (`additions_json`), `Angsuran ke-n` payment modal (free amount `<= remaining_balance`), and installment cancellation button (shifting `monthly_summary` & `yearly_summary`). Replace `generateNextCompactRegister({ table: 'store_credit_payments' })` if needed cleanly.
  - `src/pages/admin/GagalDebet.tsx` + `FailedDebitDetailModal.tsx` + `FailedDebitExportImportModal.tsx`: add manual `due_date` input, overdue Admin override flow on top-up, and `Angsuran ke-n` + cancel action inside detail modal.
  - `src/pages/admin/PengajuanPinjaman.tsx:1003,1087,1464-1471`: convert `BAYAR_SENDIRI` section to Mesin 3 `flexible_credits` (accumulation + manual `due_date` + overdue override + `Angsuran ke-n` modal) instead of Mesin 1 `loans`.
  - `/admin/setoran` (`SetoranPage` / `TerimaSetoran`): integrate `BON_TOKO`, `DANA_TALANGAN`, `BAYAR_SENDIRI` tabs/items via updated `setoranService.ts`.

---

## Q8. `scripts/backfill-three-engines.mjs` Analysis & Required Adjustments

- **Current Logic (`scripts/backfill-three-engines.mjs:429-650, 718-754`):**
  - `backfillFlexibleCredits()` (`:429-650`): reads legacy `store_credit_installment_plans` (`id = 'fc-bon-' + plan.id`) and `failed_debits` (`id = 'fc-fd-' + fd.id`), writes `flexible_credits`, and puts totals into a single `monthlySummary[openedDate.slice(0, 7)]` bucket rather than full per-month/per-year timeline reconstruction.
  - `runReconciliationGate()` (`:718-754`): executes:
    - `SUM(flexible_credits.remaining_balance WHERE credit_type='BON_TOKO')` vs `SUM(store_credit_installment_plans.remaining_amount WHERE status='active')`
    - `SUM(flexible_credits.remaining_balance WHERE credit_type='DANA_TALANGAN')` vs `SUM(failed_debits.remaining_balance WHERE status='active')`
    - Fails (`exit 1`) if `diff !== 0`.
- **Will It Still Give `Rp 0` After Legacy Writes Stop?**
  - **Only if the DB contains zero post-cutover `flexible_credits` rows** (e.g., after E2E cleanup back to 0 rows). As soon as real post-cutover POS Bon Toko, Dana Talangan, or Bayar Sendiri cycles are created/paid in `flexible_credits` without writing to `store_credit_installment_plans` / `failed_debits`, **`runReconciliationGate()` WILL FAIL (`diff !== 0`, `exit 1`)!**
- **Required Adjustments:**
  1. In `backfillFlexibleCredits()`:
     - Never overwrite or collide (`uq_flexible_credits_active`) with existing native post-cutover rows in `flexible_credits` for the same `(member_id, credit_type)`.
     - Use the same timeline reconstruction logic as `rebuildFlexibleCreditSummaries` so multi-month legacy additions/installments populate accurate `monthly_summary_json` & `yearly_summary_json` buckets.
  2. In `runReconciliationGate()`:
     - Add strict **Engine 3 internal reconciliation** across ALL 4 `credit_type`s (`BON_TOKO`, `DANA_TALANGAN`, `BAYAR_SENDIRI`, `SISA_KLIRING`): verify `SUM(total_principal_accumulated) - SUM(total_paid) === SUM(remaining_balance)` and JSON array sums (`SUM(additions[].amount) == total_principal_accumulated`, `SUM(installments[].amount) == total_paid`) with **`Rp 0` tolerance**.
     - Scope legacy comparison (`store_credit_installment_plans`, `failed_debits`) ONLY to untouched migrated rows (`id LIKE 'fc-bon-%'` / `'fc-fd-%'` where `flexible_credits` has not diverged via post-cutover native mutations, or compare migrated baseline separately from native post-cutover rows) so real post-cutover transactions pass cleanly at `Rp 0`.

---

## Q9. E2E Testing Infrastructure (Mirrored from Phase 117)

From `.gsd/phases/117/E2E-REPORT.md`, `117-12-PLAN.md`, and `117-12-SUMMARY.md`:
1. **Build & Local Migrations:** `npm run build` followed by ensuring `npx wrangler d1 migrations apply siskop-db --local` is applied cleanly.
2. **Start Pages Dev Server:** Launch `npx wrangler pages dev dist --local --port 8788` (background daemon on localhost `8788`, waiting until `/api/sync/versions` or `/` responds `200`).
3. **Baseline Snapshot:** Record pre-test row counts + `sync_versions` / `dashboard_metrics` / `fiscal_monthly_summaries` values in local D1 via `npx wrangler d1 execute siskop-db --local`.
4. **Synthetic Auth & Member Setup:** Seed a temporary PBKDF2-SHA256 admin user (plus test `anggota` rows) in local D1, then obtain a real session cookie (`siskop_session`) by hitting `POST http://127.0.0.1:8788/api/auth/login` with JSON `{ email, password }`. (Also verify `admin_override_auth` using that admin's `email` & `password`!)
5. **Execute Brief's 6 Live Scenarios:**
   - **Scenario A:** POS Bon Toko (`BON_TOKO`) multi-checkout accumulation (`paid_credit` + manual `due_date`), verify 0 `cash_flow` rows for credit, `sync_versions.flexible_credits` bumped, and `uq_flexible_credits_active` keeps 1 `ACTIVE` row.
   - **Scenario B:** Overdue guard (`due_date` in the past + `remaining_balance > 0`): POS & Gagal Debet top-up without override -> `409 OVERDUE_ADMIN_APPROVAL_REQUIRED`; wrong admin password -> `403`; valid Admin `email` + `password` + `reason` -> `200` with `overdue_override: true` metadata recorded in `additions_json`.
   - **Scenario C:** `DANA_TALANGAN` create, accumulate, and partial + full installment (`Angsuran ke-n`), verifying consolidated `cash_flow` (`TALANGAN_GAGAL_DEBET` & `PELUNASAN_GAGAL_DEBET`) and `PAID` status transition + opening new cycle afterwards (`uq_flexible_credits_active` allows 1 `PAID` + 1 new `ACTIVE`).
   - **Scenario D:** `BAYAR_SENDIRI` creation routed through Mesin 3 (`/api/flexible-credits`), `POST /api/loans` rejecting `BAYAR_SENDIRI` (`400`), `SISA_KLIRING` blocked on `/api/flexible-credits` (`400`).
   - **Scenario E:** Cancel installment (`Angsuran ke-n` on `PAID` / `ACTIVE` cycle), verifying `status` reverts `PAID -> ACTIVE`, `remaining_balance` increases, subsequent `installment_number` & `balance_after` shift, and `monthly_summary_json` / `yearly_summary_json` shift accurately; plus `409` guard if newer `ACTIVE` row exists for same `(member_id, credit_type)`.
   - **Scenario F:** Consistency gates: `GET /api/audit-orphan/scan` returns 0 orphans, `audit_logs` has 0 new rows, legacy tables (`store_credit_*`, `failed_debits*`) stay at 0 rows.
6. **Cleanup & Verification:** Stop port 8788 server, delete synthetic test rows (`cash_flow`, `sales`, `sale_items`, `flexible_credits`, `anggota`, test `users`) in dependency order, restore `sync_versions`, `dashboard_metrics`, `fiscal_monthly_summaries` to baseline, re-run `node scripts/backfill-three-engines.mjs` confirming **`Rp 0` diff**, and record all exact HTTP/SQL outputs in `.gsd/phases/118/E2E-REPORT.md`.

---

## Q10. Critical Risks, Pitfalls & Vitest Impact

1. **`cash_flow` Category Harmonization (`audit-orphan/scan.ts` & `cash-flow/[id].ts` & `cash-flow/audit.ts`):**
   - Existing categories (`'Pelunasan Bon Toko'`, `'TALANGAN_GAGAL_DEBET'`, `'PELUNASAN_GAGAL_DEBET'`) are hardcoded across `cash-flow/[id].ts:34,49-50`, `audit-orphan/scan.ts:183-184,623-638`, and `cash-flow/audit.ts`.
   - `BAYAR_SENDIRI` disbursement (`cash_out`) & repayment (`cash_in`) (plus future `SISA_KLIRING` repayment) need consistent category names registered in BOTH `SYSTEM_LINKED_CATEGORIES` (`cash-flow/[id].ts`), `audit-orphan/scan.ts` (matching against `flexible_credits.additions_json[].ref` and `installments_json[].ref`), `cash-flow/audit.ts`, and `CashFlowReferenceModal.tsx`. Failing to register them will flag `BAYAR_SENDIRI` cash flows as orphan transactions (`scan.ts`) or break reference lookup modals.
2. **Financial Reports, Monthly Closing, Dashboard & Year-End Legacy Reads (`reports/financial.ts`, `fiscalMonthlySummary.ts`, `monthly-closing/preview.ts`, `dashboard.ts`, `year-end/index.ts`):**
   - `reports/financial.ts:507-556, 1132-1193`, `fiscalMonthlySummary.ts:1194-1209`, `monthly-closing/preview.ts:840-895, 1261-1315`, and `dashboard.ts:118-120, 319-328` subtract `store_credit_payments` from `sales.paid_credit` and query `store_credit_installment_plans` / `failed_debits`. If legacy writes stop while reports still read legacy tables, piutang toko & dana talangan totals will freeze/overstate balances! Must update these readers to read `flexible_credits` (plus unmigrated legacy fallback only if row not in `flexible_credits` via `fc-bon-%`/`fc-fd-%`).
   - Watch out for `year-end/index.ts:1853-1950` SHU debt offset: currently writes payments into `store_credit_payments` / `store_credit_schedules`. Update SHU offset (or ensure it writes via `flexibleCreditEngineD1` when Phase 118 stops legacy writes; note Phase 119 handles full SHU cutover).
3. **Salary Import Deduction & Batch Repayment (`salaryImportService.ts:883-889, 1062-1089` & `store-credit/payments.ts`):**
   - `exportPayrollBillingBySatkerExcel` builds Bon Toko and Gagal Debet deduction columns from `/api/store-credit?plan_status=active` and `/api/failed-debits?status=active`. Compatibility responses MUST populate per-member outstanding balance accurately from `flexible_credits` (remembering Mesin 3 has NO monthly schedule tenor — remaining balance is billed directly or per active cycle). Also `POST /api/store-credit/payments` (`action: 'batch_salary_import'`) must map cleanly to `applyFlexibleCreditInstallment`.
4. **Overdue Admin Override `email` vs `username` Mismatch:**
   - Because `users` (`0001:5-20`, `0008:3`) has `email` & `full_name` and NO `username`, prompting for `username` on the frontend and querying `WHERE username = ?` would fail with SQLite error `no such column: username`. Enforce `email` (case-insensitive) in SQL and label UI clearly (`Email Admin`).
5. **Consolidated `cash_flow` on Multi-Installment Cancel:**
   - When multiple `flexible_credits` installments share a consolidated daily `cash_flow` bucket (via `prepareUpsertConsolidatedCashFlowStmt`), cancelling one installment MUST use `prepareDecrementOrDeleteConsolidatedCashFlowStmt` (`depositEngineD1.ts:230-424`) — NEVER hard `DELETE` the whole day's `cash_flow` row if other members' transactions exist in that bucket!
6. **Vitest Suites Requiring Updates / Mock Adjustments:**
   - **Backend:** `functions/api/loans/engine1Loans.test.ts` (Phase 117 `BAYAR_SENDIRI` expectations `:188, 1355-1475, 2172`), `functions/api/loans/products.test.ts`, `functions/api/reports/financial.test.ts`, `functions/lib/fiscalMonthlySummary.test.ts`, `functions/api/sync/mutationHooks.test.ts`, plus **new `functions/api/flexible-credits/engine3FlexibleCredits.test.ts`**.
   - **Frontend:** `src/pages/admin/PengajuanPinjaman.test.tsx` (`BAYAR_SENDIRI` suite `:1724+`), `src/services/posCheckoutService.test.ts`, `src/components/pos/SplitPaymentModal.test.tsx`, `src/pages/pos/index.test.tsx`, `src/services/storeCreditLedgerService.test.ts`, `src/services/failedDebitService.test.ts`, `src/pages/admin/BukuBesarBonToko.test.tsx`, `src/components/pos/BayarBonModal.test.tsx`, `src/components/pos/StoreCreditScheduleModal.test.tsx`, `src/services/setoranService.test.ts`, `src/services/salaryImportService.test.ts`, `src/utils/masterSyncCache.test.ts`.

---

## Explicit Unknowns / Items to Verify During Planning & Execution

1. **`BSSIPA` vs `BAYAR_SENDIRI` Coexistence in `loan_types`:** Local D1 contains `BSSIPA` (`name: "Bayar Sendiri"`), while Phase 117/118 code/docs use `BAYAR_SENDIRI`. Confirm during Wave 4 whether `BSSIPA` stays as a legacy Mesin 1 product type or whether `PengajuanPinjaman.tsx` should offer `BAYAR_SENDIRI` distinctly from `BSSIPA` (do not alter `loan_types` seeds destructively without confirming test expectations).
2. **Exact internals of `/admin/setoran` UI (`SetoranPage` / `TerimaSetoran`) & `BukuBesarBonToko.tsx` `:180-1790`:** Line-by-line UI JSX beyond the service calls (`setoranService.ts:80` and `BukuBesarBonToko.tsx:1-180,1790-2114`) was not read in full; inspect during Wave 5 planning/execution before editing.
3. **Exact line ranges of all helper functions in `storeCreditLedgerService.ts`, `failedDebitService.ts`, `FailedDebitDetailModal.tsx`, and `cash-flow/audit.ts`:** Only targeted sections/exports were scanned; grep exact function boundaries before editing in Waves 3–5.
4. **POS Receipt / Reprint (`pos/sales/[id].ts` & thermal receipt components):** Verify during Wave 2/5 whether POS print templates display `store_credit_tenor` or need `credit_due_date` rendered cleanly.
5. **`year-end/index.ts:1853-1950` SHU Debt Offset Interaction:** Confirm during Wave 3 whether Phase 118 updates SHU offset to write `flexible_credits` directly (recommended so zero legacy writes remain anywhere) or delegates full SHU rewrite to Phase 119.

---

## Recommended Plan Decomposition (12 Atomic Plans Across 7 Waves)

| Wave | Plan ID | Scope & Atomic Tasks (2–3 Tasks Each) | Primary Files | Verification Gate |
| :--- | :--- | :--- | :--- | :--- |
| **1** | **118-01** | **Mesin 3 Pure Helpers + Backend D1 Engine Core:** Add JSON parsers, hydrator, `isFlexibleCreditOverdue`, `cancelFlexibleCreditInstallmentByRefOrNumber` to `flexibleCreditEngine.ts`; build `flexibleCreditEngineD1.ts` (hydrate, dirty-check `UPDATE`/`INSERT`, `bumpSyncVersionStmt`, consolidated `cash_flow`, `verifyOverdueAdminOverride` via `verifyPassword`). | `src/shared/engines/flexibleCreditEngine.ts`, `.test.ts`, `functions/lib/flexibleCreditEngineD1.ts` | `npx vitest run src/shared/engines/flexibleCreditEngine.test.ts` + typecheck |
| **1** | **118-02** | **Frontend `flexible_credits` Sync Cache & Base Service:** Add `'flexible_credits'` to `masterSyncCache.ts`; create `src/services/flexibleCreditService.ts` (`getSyncedActiveFlexibleCredits`, `getRealtimeMemberFlexibleCredits`, create/add, pay installment, cancel installment, `patchFlexibleCreditCache`). | `src/utils/masterSyncCache.ts`, `.test.ts`, `src/services/flexibleCreditService.ts` | `npx vitest run src/utils/masterSyncCache.test.ts` |
| **2** | **118-03** | **Canonical Mesin 3 REST Endpoints (`/api/flexible-credits/*`):** Implement `GET /api/flexible-credits` (supports `scope=active`, `member_id`, `realtime=1`, `credit_type`, `status`), `POST /api/flexible-credits` (create/accumulate + overdue Admin override `409`/`403` + `SISA_KLIRING` `400` block), `POST /api/flexible-credits/[id]/installments` (pay + `PAID` transition), `DELETE /api/flexible-credits/[id]/installments` (cancel + `409` active-cycle conflict guard). | `functions/api/flexible-credits/index.ts`, `functions/api/flexible-credits/[id]/installments.ts` | Typecheck + endpoint contract check |
| **2** | **118-04** | **POS Checkout Cutover (`functions/api/pos/checkout.ts`):** Replace `store_credit_*` reads/writes & tenor scheduling with `flexibleCreditEngineD1` (`BON_TOKO`), require `credit_due_date` when `paid_credit > 0`, enforce Admin overdue override (`409`/`403`), write 0 `cash_flow` for credit portion, bump `sync_versions('flexible_credits')`, return fresh `flexible_credit` snapshot. | `functions/api/pos/checkout.ts`, `functions/api/pos/sales/[id].ts` (check receipt) | Typecheck + POS checkout Vitest |
| **3** | **118-05** | **Bon Toko & Gagal Debet API Cutover Adapters:** Convert `store-credit/index.ts`, `store-credit/payments.ts`, `failed-debits/index.ts`, `failed-debits/payments.ts` to read/write `flexible_credits` via `flexibleCreditEngineD1` (`BON_TOKO` / `DANA_TALANGAN`), remove all `writeAuditLog` calls, add `due_date` + overdue override + cancel installment support, and support `flexible_credits` in `registers/next.ts`. | `functions/api/store-credit/*`, `functions/api/failed-debits/*`, `functions/api/registers/next.ts` | Typecheck + zero `writeAuditLog` grep on cutover endpoints |
| **3** | **118-06** | **Orphan Audit, Financial Reports, Closing & `BAYAR_SENDIRI` Backend Cutover:** Update `audit-orphan/scan.ts`, `cash-flow/[id].ts`, `cash-flow/audit.ts` for Mesin 3 refs & categories; update `reports/financial.ts`, `fiscalMonthlySummary.ts`, `monthly-closing/preview.ts`, `dashboard.ts`, `year-end/index.ts` to source Mesin 3 from `flexible_credits`; reject `BAYAR_SENDIRI` in `POST /api/loans` (`400`). | `functions/api/audit-orphan/scan.ts`, `functions/api/cash-flow/[id].ts`, `functions/api/cash-flow/audit.ts`, `functions/api/reports/financial.ts`, `functions/lib/fiscalMonthlySummary.ts`, `functions/api/monthly-closing/preview.ts`, `functions/api/dashboard.ts`, `functions/api/year-end/index.ts`, `functions/api/loans/index.ts` | Backend Vitest (`engine1Loans`, `financial`, `fiscalMonthlySummary`) |
| **4** | **118-07** | **Frontend Services Cutover:** Update `posCreditService.ts`, `posCheckoutService.ts` (`creditDueDate`, `adminOverrideAuth`, `patchCachedMasterData('flexible_credits')`), `storeCreditLedgerService.ts`, `failedDebitService.ts`, `salaryImportService.ts` (Bon/Gagal Debet payroll columns), `loanService.ts` (remove `BAYAR_SENDIRI` Mesin 1 path), and add Mesin 3 categories (`BON_TOKO`, `DANA_TALANGAN`, `BAYAR_SENDIRI`) to `setoranService.ts`. | `src/services/{posCreditService,posCheckoutService,storeCreditLedgerService,failedDebitService,salaryImportService,loanService,setoranService}.ts` | Frontend service Vitest suite |
| **5** | **118-08** | **POS UI Cutover (`SplitPaymentModal` & `POSPage`):** Replace tenor selector with manual `due_date` input (`creditDueDate`), show active `BON_TOKO` accumulation preview & overdue alert, implement React Admin Overdue Override modal (Email Admin + Password + Alasan, zero native dialogs), pass override on `409`, and patch cache via response snapshot. | `src/pages/pos/index.tsx`, `src/components/pos/SplitPaymentModal.tsx`, `src/components/pos/MemberCreditBadge.tsx` | `SplitPaymentModal.test.tsx`, `pos/index.test.tsx` |
| **5** | **118-09** | **Bon Toko, Gagal Debet, Setoran & `BAYAR_SENDIRI` UI Cutover:** Update `BukuBesarBonToko.tsx` + `BayarBonModal.tsx` + `StoreCreditScheduleModal.tsx` (`Angsuran ke-n` + cancel), `GagalDebet.tsx` + `FailedDebitDetailModal.tsx` (`due_date`, overdue override, `Angsuran ke-n` + cancel), `/admin/setoran` UI (`BON_TOKO`/`DANA_TALANGAN`/`BAYAR_SENDIRI`), and `PengajuanPinjaman.tsx` (`BAYAR_SENDIRI` -> `/api/flexible-credits`). | `src/pages/admin/{BukuBesarBonToko,GagalDebet,PengajuanPinjaman}.tsx`, `src/components/{pos/BayarBonModal,pos/StoreCreditScheduleModal,admin/FailedDebitDetailModal}.tsx`, setoran page | Component Vitest suites + `0` native alert/confirm/prompt check |
| **6** | **118-10** | **Backfill & Reconciliation Gate Upgrade (`backfill-three-engines.mjs`):** Update `backfillFlexibleCredits()` to skip existing/newer native Mesin 3 `(member_id, credit_type)` rows and build complete `monthly_summary_json`/`yearly_summary_json`; update `runReconciliationGate()` to assert `Rp 0` Mesin 3 internal consistency across all 4 `credit_type`s + scoped legacy parity on untouched backfill rows. | `scripts/backfill-three-engines.mjs` | `node scripts/backfill-three-engines.mjs` (`--local`) passes `Rp 0` |
| **6** | **118-11** | **Comprehensive Unit & Integration Tests (`engine3FlexibleCredits.test.ts` + Existing Test Suite):** Add `functions/api/flexible-credits/engine3FlexibleCredits.test.ts` covering all 7 business rules (accumulation, manual due date, overdue `409`/`403`/`200`, `SISA_KLIRING` block, `BAYAR_SENDIRI` Mesin 1 block, `Angsuran ke-n` + `PAID` closure, installment cancel shifting `monthly_summary`/`yearly_summary` & `409` active-cycle guard, zero `audit_logs`); update impacted Vitest suites and run full `npm run build` + Vitest + typecheck. | `functions/api/flexible-credits/engine3FlexibleCredits.test.ts`, impacted `.test.ts(x)` files | Full Vitest pass + `npm run build` clean |
| **7** | **118-12** | **Live Local D1 E2E & Reconciliation Sign-off:** Run local `wrangler pages dev dist --local --port 8788`, execute all 6 live HTTP/SQL scenarios + `/api/audit-orphan/scan`, confirm 0 `audit_logs` & 0 legacy table writes, restore exact baseline D1 state, run `node scripts/backfill-three-engines.mjs` (`Rp 0` gate), and write `.gsd/phases/118/E2E-REPORT.md`. | `.gsd/phases/118/E2E-REPORT.md` (local D1 cleaned back to baseline) | All 6 E2E scenarios PASS + `Rp 0` diff + `scripts/validate-all.ps1` |
