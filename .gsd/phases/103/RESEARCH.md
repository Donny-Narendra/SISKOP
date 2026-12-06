# Phase 103 Research — Fase 4 Wave 4: Arus Kas Manual, Gagal Debet (Dana Talangan), Kliring Anggota Keluar Atomik D1, & Audit Data Orphan

**Date:** 2026-12-06  
**Discovery Level:** 2  
**Scope:** D1 Schema, Supabase Reference Migrations, Backend Helpers (`functions/lib/`), and Frontend Services & Pages for Phase 103.

---

## 1. D1 Schema Reference (Cloudflare D1 / SQLite)

All Rupiah nominal columns are `INTEGER` (no `REAL` for Rupiah), booleans are `INTEGER` (`0`/`1`), UUIDs are `TEXT PRIMARY KEY`, and dates/timestamps are `TEXT` (ISO-8601).

### 1.1 `cash_flow` (`migrations/0003_pos_cashflow_closing.sql:361-375`)
| Column | Type / Constraint | Notes |
|---|---|---|
| `id` | `TEXT PRIMARY KEY` | UUID |
| `direction` | `TEXT NOT NULL CHECK (direction IN ('in', 'out'))` | **NOT `type`** |
| `amount` | `INTEGER NOT NULL DEFAULT 0` | Nominal Rupiah (positif) |
| `category` | `TEXT NOT NULL` | e.g., `TALANGAN_GAGAL_DEBET`, `PELUNASAN_GAGAL_DEBET`, `KLIRING_ANGGOTA_KELUAR`, `beban_operasional`, `angsuran_pinjaman`, `SALDO_AWAL_SIMPANAN` |
| `reference_id` | `TEXT` | Nullable UUID/ref |
| `description` | `TEXT` | Nullable |
| `transaction_date` | `TEXT NOT NULL DEFAULT (date('now'))` | Format `YYYY-MM-DD` |
| `created_by` | `TEXT REFERENCES users(id) ON DELETE SET NULL` | Nullable |
| `created_at` | `TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))` | ISO-8601 UTC |

- **Indexes:** `idx_cash_flow_transaction_date`, `idx_cash_flow_category`, `idx_cash_flow_direction`.
- **Schema Discrepancy Alert:** `cash_flow` in D1 has **NO** `type`, **NO** `notes`, **NO** `period_year`, and **NO** `period_month` columns. Period filtering must use `transaction_date` (e.g., `YYYY-MM-01` .. `YYYY-MM-31` or `substr(transaction_date, 1, 7)`).

---

### 1.2 Gagal Debet / Dana Talangan (`migrations/0003_pos_cashflow_closing.sql:377-419`)

**Exact table names:** `failed_debits` and `failed_debit_transactions` (NOT `failed_debit_payments` or `failed_debit_schedules`).

#### `failed_debits` (`migrations/0003_pos_cashflow_closing.sql:377-397`)
| Column | Type / Constraint |
|---|---|
| `id` | `TEXT PRIMARY KEY` |
| `member_id` | `TEXT NOT NULL REFERENCES anggota(id) ON DELETE CASCADE` |
| `total_principal` | `INTEGER NOT NULL DEFAULT 0 CHECK (total_principal >= 0)` |
| `total_paid` | `INTEGER NOT NULL DEFAULT 0 CHECK (total_paid >= 0)` |
| `remaining_balance` | `INTEGER NOT NULL DEFAULT 0 CHECK (remaining_balance >= 0)` |
| `status` | `TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paid_off'))` |
| `period_year` | `INTEGER` |
| `period_month` | `INTEGER CHECK (period_month IS NULL OR (period_month >= 1 AND period_month <= 12))` |
| `transaction_date` | `TEXT NOT NULL DEFAULT (date('now'))` |
| `notes` | `TEXT` |
| `created_by` | `TEXT REFERENCES users(id) ON DELETE SET NULL` |
| `created_at` | `TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))` |
| `updated_at` | `TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))` |

- **Unique Partial Index:** `uq_failed_debits_one_active_per_member ON failed_debits (member_id) WHERE status = 'active'` (`0003:393-395`) — guarantees at most 1 active failed debit account per member.

#### `failed_debit_transactions` (`migrations/0003_pos_cashflow_closing.sql:399-419`)
| Column | Type / Constraint |
|---|---|
| `id` | `TEXT PRIMARY KEY` |
| `failed_debit_id` | `TEXT NOT NULL REFERENCES failed_debits(id) ON DELETE CASCADE` |
| `member_id` | `TEXT NOT NULL REFERENCES anggota(id) ON DELETE CASCADE` |
| `tx_type` | `TEXT NOT NULL CHECK (tx_type IN ('disbursement', 'topup', 'note_adjustment', 'payment'))` |
| `amount` | `INTEGER NOT NULL DEFAULT 0 CHECK (amount >= 0)` |
| `balance_after` | `INTEGER NOT NULL DEFAULT 0 CHECK (balance_after >= 0)` |
| `payment_method` | `TEXT` |
| `receipt_number` | `TEXT` |
| `tx_date` | `TEXT NOT NULL DEFAULT (date('now'))` |
| `period_year` | `INTEGER` |
| `period_month` | `INTEGER CHECK (period_month IS NULL OR (period_month >= 1 AND period_month <= 12))` |
| `transaction_date` | `TEXT NOT NULL DEFAULT (date('now'))` |
| `description` | `TEXT NOT NULL` |
| `created_by` | `TEXT REFERENCES users(id) ON DELETE SET NULL` |
| `created_at` | `TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))` |

---

### 1.3 Kliring Anggota Keluar (Settlement) Tables

#### `member_clearance_logs` (`migrations/0003_pos_cashflow_closing.sql:421-436`)
**Exact table name:** `member_clearance_logs` (NOT `member_settlements`).
| Column | Type / Constraint |
|---|---|
| `id` | `TEXT PRIMARY KEY` |
| `anggota_id` | `TEXT NOT NULL REFERENCES anggota(id) ON DELETE CASCADE` |
| `settlement_type` | `TEXT NOT NULL CHECK (settlement_type IN ('INSTANT_PAYOFF', 'TRANSFERRED_TO_DEBTOR', 'SURPLUS_PAYOUT'))` |
| `total_savings` | `INTEGER NOT NULL DEFAULT 0` |
| `total_loans` | `INTEGER NOT NULL DEFAULT 0` |
| `net_amount` | `INTEGER NOT NULL DEFAULT 0` |
| `payment_method` | `TEXT` |
| `notes` | `TEXT` |
| `processed_by` | `TEXT REFERENCES users(id) ON DELETE SET NULL` |
| `created_at` | `TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))` |

#### `anggota` (`migrations/0002_members_savings_loans.sql:12-43`)
- `id`, `nomor_referensi`, `nrp TEXT NOT NULL UNIQUE`, `nama`, `satker`, `tanggal_lahir`
- `status TEXT NOT NULL DEFAULT 'aktif' CHECK (status IN ('aktif', 'nonaktif'))` (note: `'keluar'` is NOT valid in D1 CHECK constraint; must use `'nonaktif'`)
- `membership_status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (membership_status IN ('ACTIVE', 'SUSPENDED', 'PENDING_RESIGNED', 'READY_TO_RESIGN', 'RESIGNED', 'BLOCKED'))`
- `tgl_awal_anggota TEXT`, `tgl_keluar_anggota TEXT`, `joined_at TEXT`, `suspended_at TEXT`, `suspension_reason TEXT`
- `master_thp INTEGER`, `take_home_pay INTEGER`, `angsuran_lain_lain INTEGER`, `bank_account_number TEXT`, `bank_name TEXT`, `user_id TEXT`, `created_at`, `updated_at`

#### `member_deposits` (`migrations/0002_members_savings_loans.sql:101-109` + `migrations/0004_member_deposits_balance.sql:3`)
- `id`, `member_id` (FK `anggota`), `deposit_type_id` (FK `deposit_types`), `is_terminated INTEGER (0/1)`, `balance INTEGER NOT NULL DEFAULT 0` (added in `0004`), `created_at`, `updated_at`, `UNIQUE (member_id, deposit_type_id)`.

#### `deposit_transactions` (`migrations/0002_members_savings_loans.sql:114-131`)
- `id`, `member_deposit_id` (FK `member_deposits`), `amount INTEGER`, `transaction_type TEXT NOT NULL DEFAULT 'deposit'`, `for_month`, `for_year`, `period_month`, `period_year`, `transaction_date`, `payment_method`, `reference_no`, `reference_id`, `description`, `notes`, `created_by`, `created_at`.

#### `loans` (`migrations/0002_members_savings_loans.sql:159-201`)
- `id`, `loan_number UNIQUE`, `member_id` (FK `anggota`), `loan_type_id`, `refinanced_loan_id`, `topup_settlement_amount`, `purpose`, `item_description`, `amount`, `principal_amount`, `cost_price`, `markup_amount`, `tenor`, `agreed_tenor_months`, `monthly_target`, `planned_installment_amount`, `sisa_pinjaman`, `status` (`CHECK (LOWER(status) IN ('draft','pending','approved','active','berjalan','disbursed','paid','paid_off','completed','rejected','defaulted'))`), `start_date`, `transaction_date`, `disbursed_at`, `approved_by`, `approved_at`, `applied_at`, `notes`, `created_at`, `updated_at`.

#### `loan_schedules` (`migrations/0002_members_savings_loans.sql:207-220`)
- `id`, `loan_id` (FK `loans`), `period_number`, `due_date`, `target_amount`, `principal_portion`, `margin_portion`, `paid_amount`, `status CHECK (status IN ('unpaid', 'partial', 'paid'))`, `created_at`, `updated_at`, `UNIQUE (loan_id, period_number)`.

#### `loan_repayments` (`migrations/0002_members_savings_loans.sql:225-241`)
- `id`, `loan_id` (FK `loans`), `schedule_id` (FK `loan_schedules`), `amount_paid`, `principal_portion`, `margin_portion`, `period_year`, `period_month`, `transaction_date`, `payment_date`, `payment_method`, `receipt_number`, `notes`, `created_by`, `created_at`.

#### Store Credit Tables (`migrations/0003_pos_cashflow_closing.sql:296-356`)
- `store_credit_installment_plans`: `id`, `member_id`, `latest_sale_id`, `previous_unpaid_balance`, `new_credit_amount`, `total_consolidated_debt`, `tenor_months`, `monthly_installment`, `status CHECK (status IN ('active', 'superseded', 'paid_off'))`, `created_by`, `created_at`, `updated_at`.
- `store_credit_schedules`: `id`, `plan_id`, `member_id`, `period_number`, `due_year`, `due_month`, `due_date`, `period_year`, `period_month`, `transaction_date`, `target_amount`, `paid_amount`, `status CHECK (status IN ('unpaid', 'partial', 'paid'))`, `paid_at`, `receipt_number`, `notes`, `created_at`.
- `store_credit_payments`: `id`, `sale_id`, `member_id`, `amount CHECK (amount > 0)`, `payment_date`, `transaction_date`, `period_year`, `period_month`, `payment_method`, `receipt_number`, `notes`, `created_by`, `created_at`.

---

### 1.4 Tables Scanned by `orphanAuditService.ts` vs D1 Availability
In `src/services/orphanAuditService.ts:1387-1471`, `scanAllOrphanRecords()` reads 11 tables:
1. `cash_flow` — **EXISTS in D1** (`0003:361`)
2. `loans` — **EXISTS in D1** (`0002:159`)
3. `loan_schedules` — **EXISTS in D1** (`0002:207`)
4. `loan_repayments` — **EXISTS in D1** (`0002:225`)
5. `loan_installments` — **DOES NOT EXIST in D1** (legacy Supabase table; D1 API MUST return `[]` safely, never query it unconditionally)
6. `anggota` — **EXISTS in D1** (`0002:12`)
7. `member_deposits` — **EXISTS in D1** (`0002:101`)
8. `deposit_transactions` — **EXISTS in D1** (`0002:114`)
9. `lebaran_disbursement_cycles` — **DOES NOT EXIST in D1** (legacy Supabase table; D1 API MUST return `[]` safely)
10. `sales` — **EXISTS in D1** (`0003:234`)
11. `store_credit_payments` — **EXISTS in D1** (`0003:339`)

Deletable tables (`ALLOWED_DELETE_TABLES` in `src/services/orphanAuditService.ts:18-24, 109-116`):
`'cash_flow' | 'loans' | 'member_deposits' | 'loan_schedules' | 'loan_repayments' | 'deposit_transactions'` — all 6 exist in D1.

---

## 2. Supabase Reference Migrations (Business Rules & Edge Cases)

### 2.1 Member Settlement / Kliring (`009`, `010`, `013`, `046`, `047`, `048`)
- **Savings Calculation (`048_fix_member_deposit_settlement_ledger.sql:5-34`):**
  - Compute net balance directly from `deposit_transactions` (NOT `member_deposits.balance` cache):
    `MAX(0, SUM(CASE WHEN tx.transaction_type = 'deposit' THEN tx.amount ELSE -tx.amount END))` grouped by deposit type (`deposit_types.name`, `can_be_withdrawn`).
  - Frontend `settlementService._getManualDepositSettlement` (`src/services/settlementService.ts:573-586`) includes all deposits with `realBalance > 0 || isCorePokok || isActiveType`.
- **Loan Calculation (`046_fix_member_loan_settlement_balance.sql:6-32`):**
  - Active loans: `WHERE member_id = ? AND status IN ('approved', 'active')` (note: D1 also supports `'berjalan'`, `'disbursed'` — consider matching `LOWER(status) IN ('approved', 'active', 'berjalan', 'disbursed')` or matching existing `['approved', 'active']`).
  - `principal_amount = COALESCE(NULLIF(principal_amount, 0), amount, 0)` (note: in D1 `principal_amount` has `DEFAULT 0`, so use `CASE WHEN principal_amount > 0 THEN principal_amount ELSE amount END`, NOT plain `COALESCE`!).
  - `total_paid = COALESCE(SUM(lr.amount_paid), 0)`.
  - `remaining_balance = MAX(0, principal_amount - total_paid)`.
  - **Double-negation guard (`046:55`):** `total_kewajiban = MAX(0, ABS(SUM(remaining_balance)))`; `net_settlement = total_hak - total_kewajiban`.
- **Instant Payoff / Surplus Clearance (`047_settle_loan_schedules_on_clearance.sql:7-105`):**
  - `settlement_type = net_settlement >= 0 ? 'SURPLUS_PAYOUT' : 'INSTANT_PAYOFF'`.
  - For each active loan (`status IN ('approved', 'active')`), loop unpaid/partial `loan_schedules` ordered by `period_number ASC`:
    - `shortfall = MAX(0, target_amount - paid_amount)`.
    - If `shortfall > 0`, insert into `loan_repayments` with `payment_method = COALESCE(paymentMethod, 'POTONG_SIMPANAN_KLIRING')`, `notes = COALESCE(notes, 'Pelunasan otomatis melalui kliring anggota keluar (net settlement)')`, `payment_date = nowIso`, `transaction_date = todayJakarta`.
    - Update `loan_schedules SET paid_amount = target_amount, status = 'paid'`.
  - Update `loans SET status = 'completed', sisa_pinjaman = 0, updated_at = nowIso`.
  - Update `anggota SET status = 'nonaktif', membership_status = 'RESIGNED', tgl_keluar_anggota = COALESCE(tgl_keluar_anggota, todayJakarta), updated_at = nowIso`.
  - **NRP Prefix Trigger (`013_member_resignation_nrp_trigger.sql:4-43`):** In Supabase, a `BEFORE UPDATE` trigger prefixed `anggota.nrp` with `(lama X) ` when transitioning from `aktif` to `nonaktif` or into `RESIGNED`/`PENDING_RESIGNED` (scanning max existing `(lama N) <baseNrp>` across `anggota`). D1 has NO triggers — **replicate this logic atomically inside the D1 settlement endpoint** (and update `nrp` in the same `db.batch()`), otherwise re-joining with the same NRP later will hit `UNIQUE(nrp)`!
  - Insert `member_clearance_logs` (`anggota_id`, `settlement_type`, `total_savings`, `total_loans`, `net_amount`, `payment_method`, `notes`, `processed_by`).
  - **Idempotent Cash Flow (`src/services/settlementService.ts:249-404`):** If `net_settlement !== 0`, insert 1 row in `cash_flow` with `direction = net_settlement > 0 ? 'out' : 'in'`, `category = 'KLIRING_ANGGOTA_KELUAR'`, `amount = Math.abs(net_settlement)`, `reference_id = memberId`, `description = formatMemberClearanceCashFlowDescription(...)`, `transaction_date = todayJakarta`. Guard against duplicate `cash_flow` rows for the same `memberId` + `KLIRING_ANGGOTA_KELUAR`.
- **Debtor Transition Clearance (`046_fix_member_loan_settlement_balance.sql:86-125`):**
  - Only allowed when `net_settlement < 0` (deficit). If `net_settlement >= 0`, return `400` error (`'Opsi Piutang hanya berlaku untuk anggota dengan defisit (utang melebihi simpanan).'`).
  - Update `anggota SET membership_status = 'PENDING_RESIGNED', updated_at = nowIso` (plus NRP `(lama X) ` prefix per `013_member_resignation_nrp_trigger.sql:12`). Keeps `status = 'aktif'` so installments can still be paid.
  - Insert `member_clearance_logs` with `settlement_type = 'TRANSFERRED_TO_DEBTOR'`, `payment_method = null`.

### 2.2 Gagal Debet Effective Period & Transaction Date (`20261129_create_failed_debits.sql` & `20261201_failed_debit_effective_period_transaction_date.sql`)
- **Note:** File in `supabase/migrations/` is named `20261201_failed_debit_effective_period_transaction_date.sql` (not `050_...`).
- **Effective Period Rule (`20261201:52-99, 154-196`):**
  - When `period_year` (1900..2100) and `period_month` (1..12) are provided, `transaction_date` is set to the **last calendar day** of that month (`getEffectivePeriodDateIso(periodYear, periodMonth)`).
  - `tx_date` on `failed_debit_transactions` is kept in sync with `transaction_date`.
  - When only `transaction_date` (or `tx_date`) is provided, `period_year` and `period_month` are derived from `transaction_date`.
  - Because D1 has no triggers, the API handler must compute `(period_year, period_month, transaction_date, tx_date)` explicitly using `getEffectivePeriodDateIso()` and `getTodayJakartaIso()`.
- **Cash Flow Coupling (`20261201:199-301` & `src/services/failedDebitService.ts:607-625, 779-797`):**
  - Disbursement / Top-up (`amount > 0`): insert `cash_flow` with `direction = 'out'`, `category = 'TALANGAN_GAGAL_DEBET'`, `reference_id = failedDebit.id`, `transaction_date = effectivePeriod.transactionDate`, `description = "Dana Talangan Gagal Debet — {memberLabel} ({cleanDesc})"`.
  - Payment (`alloc.amount > 0`): insert `cash_flow` with `direction = 'in'`, `category = 'PELUNASAN_GAGAL_DEBET'`, `reference_id = failedDebitId`, `transaction_date = alloc.transactionDate`, `description = "Pelunasan Gagal Debet ({receiptNumber}) — {memberLabel} (Sisa: Rp ...)"`.
  - Supports multi-period payment allocations (`periodAllocations[]`), creating 1 `failed_debit_transactions` row + 1 `cash_flow` row per allocation, all sharing the same `receipt_number` (`KW-GD-XXXXXX`), while updating `failed_debits` once atomically in `db.batch()`.

---

## 3. Existing Backend Helpers (`functions/lib/`) & Phase 102 Conventions

### `functions/lib/d1Helpers.ts`
- `executeChunkedBatch(db: D1Database, statements: D1PreparedStatement[], chunkSize = 40): Promise<D1Result[]>` (`:6-25`)
- `getEffectivePeriodDateIso(periodYear: number, periodMonth: number): string` (`:31-43`) — returns last day of month `YYYY-MM-DD`.
- `getTodayJakartaIso(now?: Date): string` (`:48-68`) — returns today in `Asia/Jakarta` `YYYY-MM-DD`.
- `toIntRupiah(value: unknown, fallback = 0): number` (`:73-88`) — safe integer Rupiah coercion.
- `normalizeSatker(value: unknown): string | null` (`:93-98`)
- `parseJsonBody(request: Request): Promise<Record<string, unknown> | null>` (`:100-110`)

### `functions/lib/audit.ts`
- `requireAdmin(context: AdminGuardContext): Response | null` (`:31-39`) — returns 403 JSON Response if `!user || user.role !== 'admin'`, else `null`.
- `writeAuditLog(db: D1Database, params: WriteAuditLogParams): Promise<WriteAuditLogResult>` (`:59-113`) — checks `cooperative_settings.audit_logging_enabled`; inserts into `audit_logs` (`tableName`, `recordId`, `action`, `oldData`, `newData`, `userId`, `userEmail`, `performerName`, `notes`).

### `functions/lib/auth.ts`
- `jsonResponse(data: unknown, status = 200, extraHeaders?: HeadersInit): Response` (`:289-299`)

### `functions/lib/types.ts`
- `Env` (`{ DB: D1Database; JWT_SECRET: string }`), `AuthUser`, `PagesData`, `AppPagesFunction = PagesFunction<Env, string, PagesData>`.

### Phase 102 Endpoint Conventions (`functions/api/store-credit/payments.ts:221-800`)
- Auth check: `if (!data.user) return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);`
- Role guard: `requireAdmin(context)` for destructive/admin-only actions (reset, delete orphan, settlement, etc.).
- Atomic writes: build `statements: D1PreparedStatement[]` and execute via `await env.DB.batch(statements)` or `await executeChunkedBatch(env.DB, statements)`.
- Audit trail: `await writeAuditLog(env.DB, { userId: data.user.id, userEmail: data.user.email, performerName: data.user.full_name, ... })` after batch succeeds.
- Error format: `{ error: 'Indonesian message' }` with HTTP 400/401/403/404/409/500.

---

## 4. Frontend Services & Pages to Migrate

### 4.1 `src/services/failedDebitService.ts`
Every Supabase call and expected return shape:
1. `getAllFailedDebits(statusFilter)` (`:355-385`)
   - Queries `failed_debits` joined with `anggota(id, nrp, nama, tanggal_lahir)` and `failed_debit_transactions(...)`, ordered by `updated_at DESC`.
   - Returns `FailedDebitRecord[]` (each with `anggota`, `transactions`, `latest_transaction`, `transaction_count`).
2. `recordOrTopupFailedDebit(payload)` (`:469-634`)
   - Checks active `failed_debits` for `memberId`, reads `anggota`, updates or inserts `failed_debits`, inserts `failed_debit_transactions` (`disbursement` | `topup` | `note_adjustment`), inserts `cash_flow` (`direction: 'out'`, `category: 'TALANGAN_GAGAL_DEBET'`, if `amount > 0`).
   - Returns `RecordOrTopupFailedDebitResult` (`{ record, transaction, mode, cashFlowRecorded, cashFlowWarning? }`).
3. `recordFailedDebitPayment(payload)` (`:636-816`)
   - Reads `failed_debits` + `anggota`, validates `status === 'active'` and `amount <= remaining_balance`, updates `failed_debits` (`total_paid`, `remaining_balance`, `status`), loops `periodAllocations` inserting `failed_debit_transactions` (`tx_type: 'payment'`) + `cash_flow` (`direction: 'in'`, `category: 'PELUNASAN_GAGAL_DEBET'`).
   - Returns `RecordFailedDebitPaymentResult` (`{ record, transaction, transactions, receiptNumber, isPaidOff, cashFlowRecorded, cashFlowWarning? }`).
4. `getFailedDebitHistory(failedDebitId)` (`:818-849`)
   - Queries `failed_debit_transactions` by `failed_debit_id` ordered chronologically.
   - Returns `FailedDebitTransaction[]`.
5. `getAllFailedDebitDataForExport(statusFilter)` (`:861-959`)
   - Queries `failed_debits` (with `anggota`) + `failed_debit_transactions`.
   - Returns `{ records: FailedDebitRecord[], transactions: FailedDebitExportTransaction[] }`.
6. `importFailedDebitsBatch(validRows, options, onProgress)` (`:1121-1351`)
   - Mode `'overwrite'`: deletes old `cash_flow` (by `reference_id` + category `TALANGAN_GAGAL_DEBET`/`PELUNASAN_GAGAL_DEBET`), `failed_debit_transactions`, and `failed_debits` per member, then inserts new header, transactions, and cash_flow entries.
   - Mode `'append'`: merges into existing active `failed_debits` or creates new.
   - Returns `{ successCount, failedCount, errors }`.
7. `resetAllFailedDebitsData()` (`:1353-1378`)
   - Deletes all `failed_debit_transactions`, `failed_debits`, and `cash_flow` where `category IN ('TALANGAN_GAGAL_DEBET', 'PELUNASAN_GAGAL_DEBET')`.
   - Returns `{ success: true }`.

### 4.2 `src/services/settlementService.ts`
Every Supabase call and expected return shape:
1. `getSettlementByMember(memberId)` (`:57-105`)
   - Currently calls `_getManualDepositSettlement(memberId)` (`member_deposits` + `deposit_types` + `deposit_transactions`) and `supabase.rpc('get_member_loan_settlement', { p_member_id })` (with fallback `_getManualLoanSettlement` on `loans` + `loan_repayments`).
   - Returns `SettlementSummary`: `{ member_id, total_hak, total_kewajiban, net_settlement, deposit_details: DepositSettlementDetail[], loan_details: LoanSettlementDetail[] }`.
2. `processInstantPayoff(memberId, paymentMethod, notes, options?)` (`:409-454`)
   - Currently calls `supabase.auth.getSession()`, `supabase.rpc('process_instant_payoff_clearance', ...)`, `settleRemainingLoanSchedules()` (updating `loan_schedules`, inserting `loan_repayments`, updating `loans`), and `recordClearanceCashFlow()` (checking/inserting `cash_flow` with `KLIRING_ANGGOTA_KELUAR`).
   - Returns `boolean` (`true`).
   - **D1 Design:** Single atomic `POST /api/settlements` endpoint executes all steps in one `env.DB.batch()` (schedules, repayments, loans, anggota status/NRP, `member_clearance_logs`, and idempotent `cash_flow`).
3. `processDebtorTransition(memberId, notes)` (`:459-474`)
   - Currently calls `supabase.auth.getSession()` and `supabase.rpc('process_debtor_transition_clearance', ...)`.
   - Returns `boolean` (`true`).
4. `processClearance(memberId, options?)` (`:479-512`)
   - Legacy wrapper calling `supabase.rpc('process_member_clearance', ...)` + `settleRemainingLoanSchedules` + `recordClearanceCashFlow`. Can delegate to the same D1 atomic endpoint (`mode: 'instant_payoff'`).

### 4.3 `src/services/orphanAuditService.ts`
Every Supabase call and expected return shape:
1. `scanAllOrphanRecords()` (`:1387-1492`)
   - Currently fetches 11 tables via `fetchAllPaginatedRows` and runs pure `analyzeOrphanRecords(dataset)` on the client.
   - Returns `OrphanScanResult`: `{ items: OrphanRecordItem[], scannedAt: string, summary: OrphanScanSummary }`.
   - **Note:** `analyzeOrphanRecords()` is ~970 lines of pure JS business logic with extensive unit tests. Fetching the 9 D1 tables via a single backend endpoint (e.g., `GET /api/audit/orphan` returning `OrphanScanDataset` or pre-analyzed items) keeps 100% parity with `analyzeOrphanRecords` and avoids duplicating complex cross-table regex matching!
2. `deleteOrphanRecords(items)` (`:1497-1559`)
   - Groups `items` by `sourceTable` (whitelisted to `ALLOWED_DELETE_TABLES`) and deletes by `id` in chunks of 100.
   - Returns `{ deletedCount: number, errors: string[] }`.
3. `cleanupRedundantLegacySaldoAwalRepayments(loanIds)` (`:1566-1641`) & `cleanupRedundantLegacyTopupRepayments(loanIds)` (`:1647-1760`)
   - Queries `loan_repayments` (and `loan_schedules` for topup) by `loan_id`, filters redundant lump-sum rows, deletes them by `id`.
   - Returns `{ deletedCount: number, errors: string[] }`.
4. `syncUnreceiptedInstallments(items)` (`:1770-2075`)
   - For each `missing_receipt_and_cashflow` item: idempotently inserts missing `loan_repayments` (`KW-TOPUP/...` or `KW-MIGRASI/...`) and missing `cash_flow` (`direction: 'in'`, `category: 'angsuran_pinjaman'`), then runs the redundant legacy cleanup functions.
   - Returns `SyncUnreceiptedInstallmentsResult`: `{ syncedCount, createdReceiptsCount, createdCashFlowsCount, skippedCount, errors }`.

### 4.4 `src/services/salaryImportService.ts` (Remaining Supabase References Only)
1. Lines `727-749`: `supabase.auth.getUser()` + `supabase.from('audit_logs').insert({ action: 'IMPORT_GAJI_BULANAN', ... })`.
   - Note: `functions/api/members/batch.ts:166-175` ALREADY calls `writeAuditLog` with `action: 'BATCH_UPDATE_SALARY'` on `update_salary`! This client-side `supabase.from('audit_logs').insert` can be removed or delegated to `/api/members/batch`.
2. Lines `970-1005` (`fetchAllRowsSafe`) called from `exportPayrollBillingBySatkerExcel` (`:1044-1062`):
   - `deposit_types` (`:1044`) → migrate to `GET /api/deposits/types`.
   - `deposit_transactions` (`:1047-1051`) → migrate to `GET /api/deposits/transactions?for_year=...&for_month=...` (or existing deposits API).
   - `failed_debits` (`:1060-1062`, `status = 'active'`) → migrate to `GET /api/failed-debits?status=active`.

### 4.5 Frontend Pages & Components
| Page / Component | Route | Direct `supabase` Calls | Notes |
|---|---|---|---|
| `src/pages/admin/GagalDebet.tsx` | `/admin/gagal-debet` | **2 calls:** `:161` `supabase.from('anggota').select('id, nrp, nama, tanggal_lahir')` and `:196` `supabase.auth.getUser()` | Replace with `GET /api/members` (or `getAnggota()`) and `useAuth()` / `useOptionalAuth()`. |
| `src/components/finance/FailedDebitDetailModal.tsx` | (modal) | **0 calls** | Uses `getFailedDebitHistory` from `failedDebitService`. |
| `src/components/finance/FailedDebitExportImportModal.tsx` | (modal) | **0 calls** | Uses `getAllFailedDebitDataForExport`, `importFailedDebitsBatch` from `failedDebitService`. |
| `src/pages/admin/SettlementClearance.tsx` | `/admin/clearance` | **0 calls** | Uses `getAnggotaWithSimpanan()` + `settlementService`. Note: `:33` filters `a.status !== 'keluar'` — should also handle `a.status !== 'nonaktif' && a.membership_status !== 'RESIGNED'` if needed. |
| `src/components/settlement/ClearanceActionModal.tsx` & `ClearancePrintTemplate.tsx` | (modals) | **0 calls** | Pure UI components consuming `SettlementSummary`. |
| `src/pages/admin/AuditDataOrphan.tsx` | `/admin/audit-orphan` | **0 calls** | Uses `orphanAuditService` (`scanAllOrphanRecords`, `deleteOrphanRecords`, `syncUnreceiptedInstallments`). |
| `src/pages/admin/TerimaSetoran.tsx` → `SetoranPage.tsx` | `/admin/setoran` | **0 calls** (in `SetoranPage.tsx`) | **No Gagal Debet code exists in `SetoranPage.tsx` or `setoranService.ts`!** (`SetoranPage.tsx` already imports `apiFetch`; `setoranService.ts` still has Supabase calls for savings/loans/cash_flow, outside gagal debet). |
| `src/services/cashFlowService.ts` | (service) | `system_settings`, `deposit_transactions`, `member_deposits`, `cash_flow`, `rpc('reset_financial_transactions')` | Contains `syncOpeningSavingsBalanceToCashFlow()` and `resetFinancialTransactions()`. |
| `src/pages/admin/laporan-keuangan/index.tsx` | `/admin/laporan-keuangan` | Reads `cash_flow` (`:909, :989, :2350`), `sales`, `loans`, `loan_repayments`, `deposit_transactions`, `member_deposits`, `products`, `monthly_closings`, `stock_opname_adjustments`. | **No dedicated manual Cash Flow entry/edit/delete UI exists yet** in `src/pages/` or `src/components/`. Arus Kas Manual API (`GET/POST/DELETE /api/cash-flow`) will provide CRUD for manual `cash_flow` entries (e.g., `beban_operasional`, manual inflows/outflows) and support `cashFlowService.ts`. |

---

## 5. Unknowns & Open Questions for Planning
1. **Arus Kas Manual UI:** No existing page/modal in `src/pages/` or `src/components/` currently provides a manual `cash_flow` creation/deletion form — `laporan-keuangan/index.tsx` is read-only for `cash_flow` (aside from financial reset). Planner should decide whether Phase 103 only builds the `/api/cash-flow` CRUD endpoint (plus migrating `cashFlowService.ts`) or also adds a manual entry modal in `/admin/laporan-keuangan`.
2. **NRP Resignation Prefixing in D1:** `supabase/migrations/013_member_resignation_nrp_trigger.sql` prefixed `anggota.nrp` with `(lama X) ` via a Postgres trigger. Planner should confirm implementing this inside `POST /api/settlements` so D1 matches Supabase behavior.
3. **Existing `cashFlowAuditService.ts`:** Lines `2680-2770` and `7560-7688` of `src/services/cashFlowAuditService.ts` also read `failed_debits` and `failed_debit_transactions` via Supabase (part of Laporan Keuangan drill-down, likely Wave 5). Noted here so Phase 103 does not break its types.
