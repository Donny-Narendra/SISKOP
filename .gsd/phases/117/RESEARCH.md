---
phase: 117
title: "3-Engine Fase 3 — Cutover Mesin 1 (Pinjaman Berjadwal: 1 Baris + Jadwal Virtual 200 Bulan, Paralel Beda Jenis, Top-Up 1 Baris, Batch FIFO + Cancel Pembayaran, & Cache Lokal active_loans)"
researched_at: 2026-12-13
level: 2
---

# Phase 117 Research — Cutover Mesin 1 (Pinjaman Berjadwal)

## 1. Current Engine 1, Reference Pattern (Engine 2), & Schema

### 1.1 `src/shared/engines/loanScheduleEngine.ts` (541 lines)
Pure calculation engine already implemented in Phase 115:
- **Types**:
  - `LoanPaymentKind` (`loanScheduleEngine.ts:14`): `'REGULAR' | 'KOMPENSASI_TOPUP' | 'KOMPENSASI_KLIRING'`
  - `LoanPaymentHistoryEntry` (`:16-26`): `{ ref, date, period, kind, from_term, to_term, amount, method?, notes? }`
  - `LoanMonthlySummaryBucket` (`:28-32`): `{ paid, remaining, terms_paid }`
  - `LoanYearlySummaryBucket` (`:34-39`): `{ disbursed, paid, end_remaining, terms_paid }`
  - `LoanEngineState` (`:41-61`): 1-row state including `loan_type_code`, `first_due_period`, `monthly_installment`, `last_installment_amount`, `paid_terms_count`, `paid_principal`, `remaining_principal`, `next_unpaid_period`, `status: 'ACTIVE' | 'PAID'`, `closed_at`, `closed_reason`, `payment_history`, `monthly_summary`, `yearly_summary`.
  - `VirtualLoanScheduleRow` (`:63-72`): `{ term_number, due_period, target_amount, paid_amount, status: 'PAID' | 'UNPAID', payment_ref, payment_date, payment_kind }`
- **Exported Functions**:
  - `isValidPeriodKey`, `isValidIsoDate`, `addMonthsToPeriod`, `enumeratePeriodsInclusive` (`:98-132`)
  - `computeLoanInstallmentAmounts(principalAmount, tenorMonths)` (`:138-148`): integer `Math.floor(principal / tenor)` + remainder absorbed on `lastInstallmentAmount`.
  - `getTermTargetAmount(loan, termNumber)` (`:150-168`)
  - `generateVirtualLoanSchedule(loan)` (`:174-202`): expands `1..tenor_months` (including 200+ months) and overlays `payment_history` (including range entries `from_term..to_term`).
  - `rebuildLoanSummaries(loan, asOfPeriod?)` (`:209-322`): deterministically recalculates `paid_terms_count`, `paid_principal`, `remaining_principal`, `next_unpaid_period`, `status`, `monthly_summary`, `yearly_summary`.
  - `createLoanEngineState(input)` (`:327-371`)
  - `applyFifoLoanPayment(loan, input)` (`:376-427`): pays oldest unpaid term in full; sets `closed_at` & `closed_reason = 'LUNAS_NORMAL'` when `remaining_principal <= 0`.
  - `cancelLoanPayment(loan, targetRefOrTerm)` (`:434-461`): removes entry by `ref` or `term_number`, rebuilds summaries, restores `status = 'ACTIVE'`, `closed_at = null`, `closed_reason = null`.
  - `applyTopUpOrClearanceSettlement(loan, input)` (`:467-516`): closes all remaining unpaid terms in 1 range entry (`from_term..to_term`), sets `status = 'PAID'`, `closed_at`, `closed_reason`.
  - `pruneArchivedLoanMonthlySummary(loan, activeApprovalYearsSet)` (`:523-541`): clears `monthly_summary` only when `status === 'PAID'` and approval year has 0 active loans; preserves `yearly_summary`.
- **Identified Gaps in `loanScheduleEngine.ts` for Phase 117**:
  1. **JSON Parsers missing**: Unlike `depositSummaryEngine.ts` (which exports `parseDepositSummaryJson` / `parseDepositYearlySummaryJson`), `loanScheduleEngine.ts` lacks `parseLoanPaymentHistoryJson`, `parseLoanMonthlySummaryJson`, `parseLoanYearlySummaryJson` for safe D1 hydration.
  2. **Multi-term FIFO / Cutoff Batch helper**: `applyFifoLoanPayment` pays 1 term at a time; batch operations (`bulk_settle`, `matrix_bulk_settle`, FIFO multi-term payment, initial balance import) can loop `applyFifoLoanPayment` or use a dedicated helper (`applyFifoLoanPaymentsCount` / `applyFifoLoanPaymentsUpToPeriod`) while keeping whole-term integrity.
  3. **Non-contiguous gap edge case in `applyTopUpOrClearanceSettlement`**: `:489-491` sets `from_term = unpaidRows[0].term_number` and `to_term = unpaidRows[last].term_number`. Enforcing strict FIFO on payments and LIFO (or guarding against Top-Up cancel) prevents gaps.
  4. **Batch cancel by `ref`**: `cancelLoanPayment` (`:438-443`) uses `findIndex` (removes 1 entry). If a batch payment uses a shared `batch_ref` across multiple loans, each loan has 1 entry (or 1 entry per term with unique ref like `${batchRef}#T${term}` or `ref === batchRef`). Cancelling all entries matching a batch ref on a loan may need a loop or `cancelLoanPaymentsByRef`.

### 1.2 Reference Pattern: `functions/lib/depositEngineD1.ts` (450 lines)
Exact Engine 2 D1 helper pattern to replicate for `functions/lib/loanEngineD1.ts`:
- `hydrateDepositEngineState(row)` (`depositEngineD1.ts:102-143`) -> replicate as `hydrateLoanEngineState(row)` + virtual schedule/repayment synthesizer for legacy API response shapes.
- `buildUpdateMemberDepositEngineStmt(db, state, nowIso)` (`:149-216`) -> replicate as `buildUpdateLoanEngineStmt(db, state, nowIso)` with **dirty-check `WHERE`** comparing every Engine 1 column (`loan_type_code`, `first_due_period`, `monthly_installment`, `last_installment_amount`, `paid_terms_count`, `paid_principal`, `remaining_principal`, `sisa_pinjaman`, `next_unpaid_period`, `status`, `closed_at`, `closed_reason`, `payment_history_json`, `monthly_summary_json`, `yearly_summary_json`) so identical writes = 0 D1 row writes.
- `buildBumpMemberDepositsSyncStmt(db)` (`:221-223`) -> replicate as `buildBumpActiveLoansSyncStmt(db)` calling `bumpSyncVersionStmt(db, 'active_loans')` (`functions/lib/syncVersion.ts:12,22,79-87` — `'active_loans'` is ALREADY whitelisted!).
- Consolidated `cash_flow` helpers (`depositEngineD1.ts:230-424`): `prepareUpsertConsolidatedCashFlowStmt`, `upsertConsolidatedCashFlow`, `prepareDecrementOrDeleteConsolidatedCashFlowStmt`, `decrementOrDeleteConsolidatedCashFlow` — **can be reused directly** from `depositEngineD1.ts` (or extracted to a shared `cashFlowConsolidated.ts` / imported directly) for batch FIFO repayment & cancel pembayaran!
- Uses `toIntRupiah`, `getEffectivePeriodDateIso`, `getTodayJakartaIso` from `functions/lib/d1Helpers.ts`, and performs **0 `audit_logs` writes**.

### 1.3 Schema & Constraints (`migrations/0002_members_savings_loans.sql` & `0017_three_engine_schema_expand.sql`)
- Legacy `loans` table (`0002_members_savings_loans.sql:159-201`):
  - `status` CHECK constraint (`:177-191`): `LOWER(status) IN ('draft','pending','approved','active','berjalan','disbursed','paid','paid_off','completed','rejected','defaulted')` (case-insensitive via `LOWER(status)`). Keep writing lowercase `'pending'`, `'active'`, `'paid'`, `'rejected'` in D1 for 100% compatibility with existing queries (`WHERE status = 'active'` / `LOWER(status)`).
  - Legacy columns to keep synchronized on write: `sisa_pinjaman = remaining_principal`, `monthly_target = monthly_installment`, `planned_installment_amount = monthly_installment`, `tenor = agreed_tenor_months`, `amount = principal_amount`.
- Engine 1 expanded columns (`0017_three_engine_schema_expand.sql:22-34`):
  - `loan_type_code TEXT`, `first_due_period TEXT`, `monthly_installment INTEGER NOT NULL DEFAULT 0`, `last_installment_amount INTEGER NOT NULL DEFAULT 0`, `paid_terms_count INTEGER NOT NULL DEFAULT 0`, `paid_principal INTEGER NOT NULL DEFAULT 0`, `remaining_principal INTEGER NOT NULL DEFAULT 0`, `next_unpaid_period TEXT`, `closed_at TEXT`, `closed_reason TEXT`, `payment_history_json TEXT NOT NULL DEFAULT '[]'`, `monthly_summary_json TEXT NOT NULL DEFAULT '{}'`, `yearly_summary_json TEXT NOT NULL DEFAULT '{}'`.
- **CRITICAL UNIQUE INDEX** (`0017_three_engine_schema_expand.sql:39-41`):
  ```sql
  CREATE UNIQUE INDEX IF NOT EXISTS uq_loans_active_member_type
      ON loans (member_id, loan_type_code)
      WHERE LOWER(status) = 'active' AND loan_type_code IS NOT NULL;
  ```
  - **Ordering rule on Top-Up Approval**: `UPDATE loans SET status = 'paid', ...` on old loan(s) MUST run **before** `UPDATE loans SET status = 'active', loan_type_code = ...` on the new loan inside `db.batch()`, otherwise SQLite raises `UNIQUE constraint failed`.
  - **Guard on Cancel Pembayaran**: Cancelling a `KOMPENSASI_TOPUP` entry (or any payment on a `paid` loan when another `active` loan of the same `(member_id, loan_type_code)` already exists) MUST be rejected with `409 Conflict` to prevent violating `uq_loans_active_member_type` and corrupting Top-Up accounting.
- `sync_versions` seed (`0017_three_engine_schema_expand.sql:136-139`): `'active_loans'` already seeded at version `1` and whitelisted in `functions/lib/syncVersion.ts:12,22`.

---

## 2. Backend Endpoints Inventory

### 2.1 Primary Loan Endpoints (`functions/api/loans/`)
| File | Current Legacy Behavior | `audit_logs`? | `sync_versions`? | Phase 117 Cutover Scope |
|---|---|---|---|---|
| `functions/api/loans/index.ts` (821 L) | `GET` reads `loans` + queries `loan_schedules` for pending top-up candidates (`:402-468`). `POST` validates top-up via `loan_schedules` (`:659-684`), inserts `loans` without Engine 1 columns (`:730-762`). | Yes (`:809`) | None | **Cutover**: Add `GET ?scope=active` (for `active_loans` cache); compute top-up summary directly from Engine 1 `loans` (0 `loan_schedules` reads); populate `loan_type_code`, `monthly_installment`, `last_installment_amount`, `remaining_principal` on `POST`; remove `writeAuditLog`. |
| `functions/api/loans/[id].ts` (493 L) | `GET` reads `loans` + `loan_schedules` + `loan_repayments` (`:128-158`). `DELETE` deletes `loan_repayments`, `loan_schedules`, `cash_flow`, `loans` (`:293-298`). `PATCH`/`PUT` updates `status`, `sisa_pinjaman`, `notes` (`:417-421`). | Yes (`:314,464`) | None | **Cutover**: `GET` synthesizes virtual `schedules` + `repayments` from Engine 1 `loans` JSON (fallback to legacy only if unmigrated); `DELETE` checks `paid_terms_count === 0` & `payment_history.length === 0` (0 writes to legacy tables); `PATCH`/`PUT` syncs `remaining_principal` + bumps `'active_loans'`; remove `writeAuditLog`. |
| `functions/api/loans/[id]/approve.ts` (724 L) | `POST` generates `N` physical `loan_schedules` (`:619-640`), loops old `loan_schedules` + inserts `N` `loan_repayments` for Top-Up (`:419-567`), inserts 1 `cash_flow` `in` (`loan_repayment`) per old loan (`:547-561`) + 1 `cash_flow` `out` (`loan_disbursement`) for new loan (`:656-672`). | Yes (`:690`) | None | **Cutover**: **0 writes to `loan_schedules` & `loan_repayments`**. Old loan settled in **1 `UPDATE loans`** via `applyTopUpOrClearanceSettlement` (BEFORE new loan `UPDATE` due to `uq_loans_active_member_type`). New loan initialized via `createLoanEngineState` (`first_due_period = approvalMonth + 1`). Preserve `cash_flow` (`loan_repayment` `in` for Top-Up + `loan_disbursement` `out` for disbursement). Bump `'active_loans'`. Remove `writeAuditLog`. |
| `functions/api/loans/[id]/reject.ts` (72 L) | `POST` sets `status = 'rejected'`. | Yes (`:59`) | None | **Cutover**: Remove `writeAuditLog`. |
| `functions/api/loans/active-same-type.ts` (201 L) | `GET` queries `loans` + `loan_schedules` (`:91-103`) to summarize active same-type balance & earliest unpaid due date. | No | No | **Cutover**: Compute directly from Engine 1 `loans` (`remaining_principal`, `next_unpaid_period`, `monthly_installment`, virtual schedule) — 0 `loan_schedules` queries. |
| `functions/api/loans/matrix.ts` (264 L) | `GET` runs 3 queries: `loans`, `loan_schedules`, `loan_repayments` (`:121-182`). | No | No | **Cutover**: Query ONLY `loans` (+ `anggota` + `loan_types`), synthesize virtual `schedules` + `repayments` in memory via `loanEngineD1` (`generateVirtualLoanSchedule` + `payment_history_json`) so `LoanMatrix.tsx` & `salaryImportService.ts` get identical response shape with 0 reads on `loan_schedules` / `loan_repayments`. |
| `functions/api/loans/repayments.ts` (1462 L) | `POST` handles 4 actions (`cancel_payment`, `matrix_bulk_settle`, `bulk_settle`, `pay` single/FIFO), writing N rows to `loan_schedules`, `loan_repayments`, and 1 `cash_flow` per installment. | Yes (`:370,647,894,1205,1433`) | Only `'anggota'` on resign check (`:642,890,1201,1429`) | **Cutover**: **0 writes to `loan_schedules` & `loan_repayments`**. All actions mutate `loans` 1-row JSON via `loanScheduleEngine` (`applyFifoLoanPayment`, `cancelLoanPayment`, dirty-check `UPDATE loans`). Support new `batch_fifo` / `matrix_bulk_settle` with **1 consolidated `cash_flow` row** (`prepareUpsertConsolidatedCashFlowStmt`) & `cancel_payment` / `cancel_pembayaran` with `prepareDecrementOrDeleteConsolidatedCashFlowStmt`. Support synthetic virtual `schedule_id` (`virt:${loanId}:${termNumber}`) AND explicit `term_number` / `payment_ref` for backward compatibility! Bump `'active_loans'`. Remove `writeAuditLog`. |
| `functions/api/loans/import.ts` (592 L) | `POST` deletes & inserts `loans`, `loan_schedules`, `loan_repayments`, `cash_flow` per paid term. | No | None | **Cutover**: Build Engine 1 `loans` state (1 row per imported loan, 0 `loan_schedules` / `loan_repayments` writes, 1 consolidated `cash_flow` if `record_cash_flow`), bump `'active_loans'`. |
| `functions/api/loans/revert-pending.ts` (153 L) | `POST` resets non-pending loans to `'pending'`, deletes `cash_flow`, `loan_repayments`, `loan_schedules`. | Yes (`:121`) | None | **Cutover**: Reset Engine 1 JSON columns (`payment_history_json = '[]'`, `monthly_summary_json = '{}'`, `yearly_summary_json = '{}'`, `paid_terms_count = 0`, `paid_principal = 0`, `remaining_principal = principal`, `next_unpaid_period = NULL`, `closed_at = NULL`, `closed_reason = NULL`), bump `'active_loans'`, remove `writeAuditLog`. |
| `functions/api/loans/products.ts` (415 L) | Master `loan_types` CRUD. Already calls `bumpSyncVersion(db, 'loan_types')`. | Yes (`:180,312`) | `'loan_types'` | Keep `loan_types` master intact (remove `writeAuditLog` optional/not required for Engine 1). |

### 2.2 Secondary Backend Endpoints Reading/Writing Loans
- **Must update in Phase 117 (critical runtime impact when `loan_schedules` stops receiving new rows)**:
  1. `functions/api/pos/checkout.ts:395-406` & `functions/api/store-credit/index.ts:282-293`: Compute `cicilanBulanIni` by querying `loan_schedules`! With Engine 1, new loans have 0 `loan_schedules` rows, so these queries MUST compute monthly installment due from Engine 1 `loans` (`monthly_installment`, `last_installment_amount`, `first_due_period`, `tenor`, `payment_history_json` — or `remaining_principal > 0` & virtual schedule for `ymPrefix`).
  2. `functions/lib/dashboardMetrics.ts:127-204`: Computes `active_loans_count`, `active_loans_balance`, and `paid_off_loans_count` via `LEFT JOIN loan_schedules` / `loan_repayments`. Update to read directly from Engine 1 `loans` (`remaining_principal`, `closed_at`) with fallback to `sisa_pinjaman`.
  3. `functions/api/reports/paid-off-loans.ts:84-266`: `PAID_OFF_CANDIDATE_WHERE` & payload query `loan_schedules` + `loan_repayments`. Update to read Engine 1 `loans` (`remaining_principal <= 0` / `status = 'paid'`) and synthesize virtual `loan_schedules` + `loan_repayments` from JSON.
- **Secondary / Deferred to Later Phases (Read-only or Fase 4/5/6)**:
  - `functions/api/settlements/preview.ts:99-100` & `functions/api/settlements/process.ts:224-225,417-509` (Kliring Resign — Fase 5; note `process.ts` still writes `loan_repayments`/`loan_schedules` until Fase 5).
  - `functions/api/reports/financial.ts:342,406-408,468-470,1046-1047`, `functions/lib/fiscalMonthlySummary.ts:1099-1135,1464`, `functions/api/monthly-closing/preview.ts:782-832,1587`, `functions/api/year-end/index.ts:940-982,1154`, `functions/api/dashboard.ts:110-112,234-457` (Reporting / Closing / Dashboard — Fase 6; they already use `loans.sisa_pinjaman` fallback, and keeping `sisa_pinjaman = remaining_principal` keeps them functional during transition).
  - `functions/api/reports/members-export.ts:96-118`, `functions/api/deposits/lebaran-cycles.ts:735-777`, `functions/api/members/migrate.ts:711-860`, `functions/api/audit-orphan/scan.ts`, `functions/api/audit-orphan/sync.ts`, `functions/api/cash-flow/audit.ts`, `functions/api/system/reset.ts`.

### 2.3 `BAYAR_SENDIRI` Check
- Searched entire `functions/` and `src/` (`Select-String`): **`BAYAR_SENDIRI` does NOT exist in any `functions/api/` endpoint or `loan_types` migration yet**; it only appears as a planned `credit_type` in `migrations/0017_three_engine_schema_expand.sql:79` and `src/shared/engines/flexibleCreditEngine.ts:5,20` (for Fase 4 / Engine 3). No special workaround needed to avoid breaking it in Phase 117.

### 2.4 `cash_flow` Categories, `reference_id`, & `transaction_date` Conventions
- **Loan Disbursement** (`approve.ts:658-671`): `direction = 'out'`, `category = 'loan_disbursement'`, `reference_id = loan.id`, `transaction_date = effectiveDate` (YYYY-MM-DD). Amount = `costPrice` (for `GOODS_MARKUP`) or `totalAmount` (for `CASH_ZERO_INTEREST`).
- **Top-Up Compensation** (`approve.ts:548-561`): `direction = 'in'`, `category = 'loan_repayment'`, `reference_id = oldLoan.id` (1 consolidated row per settled old loan), `transaction_date = effectiveDate`.
- **Repayments** (`repayments.ts:582-595, 835-848, 1178-1191, 1376-1389`): `direction = 'in'`, `category = 'loan_repayment'`, `transaction_date = getEffectivePeriodDateIso(year, month)` or explicit `effectiveDate`.
  - **Engine 1 Cutover Convention**: For batch repayments (`matrix_bulk_settle` / `batch_fifo` / `bulk_settle`), write **1 consolidated `cash_flow` row** keyed by `(reference_id = batchRef, direction = 'in')` via `prepareUpsertConsolidatedCashFlowStmt`! For single `pay`, write 1 row keyed by `(reference_id = paymentRef, direction = 'in')`.
- **Cancel Pembayaran**: Decrement or delete consolidated `cash_flow` via `prepareDecrementOrDeleteConsolidatedCashFlowStmt(db, { referenceId: cancelledEntry.ref, direction: 'in', reverseAmount: cancelledEntry.amount })` (and for legacy fallback rows, delete by `reference_id` if needed).

### 2.5 "Gagal Debet" Check in Loan Cancellation
- Searched `functions/` and `src/`: **"Gagal Debet" / `failed_debits` is ONLY used for the separate Dana Talangan Gagal Debet module** (`functions/api/failed-debits/`, `src/pages/admin/GagalDebet.tsx`, `src/services/failedDebitService.ts`). Loan installment cancellation in `repayments.ts:267` already uses `action === 'cancel_payment'` and UI uses "Batalkan Pembayaran" / "Cancel Pembayaran".

---

## 3. Frontend Cache, Services, & UI Pages

### 3.1 `src/utils/masterSyncCache.ts`
- `SyncMasterTable` union (`masterSyncCache.ts:10-16`): currently `'anggota' | 'deposit_types' | 'loan_types' | 'products' | 'savings_rate_tiers' | 'member_deposits'`.
- **Phase 117 Change**: Add `'active_loans'` to `SyncMasterTable` (matching `functions/lib/syncVersion.ts:12,22`).
- **Engine 2 Reference Pattern** (`src/services/depositManagementService.ts:276-301`):
  - `getSyncedMemberDeposits` calls `loadSyncedMasterData({ tableName: 'member_deposits', fetcher: () => apiFetch('/api/deposits?view=accounts&scope=active') })`.
  - Every mutation service calls `await invalidateMasterCache('member_deposits')`.
  - Replicate as `getSyncedActiveLoans` in `src/services/loanService.ts` fetching `/api/loans?scope=active` (or `/api/loans?status=ACTIVE`), and call `await invalidateMasterCache('active_loans')` after every loan mutation (`approveLoan`, `rejectLoan`, `createLoan`, `deleteLoan`, `updateLoan`, `paySchedule`, `makePayment`, `bulkSettleLoanInstallments`, `toggleLoanSchedulePaid`, `uncheckAllLoanSchedules`, `bulkCheckAllLoansUpToMonth`, `syncInitialLoanBalances`, `revert-pending`, `setoranService.processMemberPayment`, `batchUpdateService.executeBatchUpdate`).

### 3.2 Frontend Services Inventory
| File | Key Functions & Endpoints | Phase 117 Updates |
|---|---|---|
| `src/services/loanService.ts` (1559 L) | `getActiveLoanTypes`, `syncInitialLoanBalances` (`POST /api/loans/import`), `getActiveSameTypeLoanSummary` (`GET /api/loans/active-same-type`), `bulkSettleLoanInstallments` (`POST /api/loans/repayments`), `loanService.{getLoans, getMemberActiveLoans, getLoanById, updateLoan, deleteLoan, createLoan, approveLoan, rejectLoan, paySchedule, makePayment}`. | Add `getSyncedActiveLoans` (`tableName: 'active_loans'`); expose Engine 1 fields on `Loan` interface (`loan_type_code`, `first_due_period`, `monthly_installment`, `last_installment_amount`, `paid_terms_count`, `paid_principal`, `remaining_principal`, `next_unpaid_period`, `payment_history_json`, `monthly_summary_json`, `yearly_summary_json`); call `invalidateMasterCache('active_loans')` on all mutations; add `batchFifoRepayment` & `cancelLoanRepayment` helpers. |
| `src/services/loanMatrixService.ts` (1701 L) | `getLoanMatrix` (`GET /api/loans/matrix`), `getLoanInteractiveGrid` (`GET /api/loans/:id`), `toggleLoanSchedulePaid` (`POST /api/loans/repayments` with `pay` / `cancel_payment`), `uncheckAllLoanSchedules`, `autoReconcileLoanInstallments`, `checkAllLoanUpToCurrentMonth`, `bulkCheckAllLoansUpToMonth` (`matrix_bulk_settle`). | Invalidate `'active_loans'` cache on all repayment/cancel mutations; ensure `toggleLoanSchedulePaid` passes `loan_id` + `term_number` (or `payment_ref`) alongside `schedule_id` so virtual schedule IDs (`virt:${loanId}:${term}`) work cleanly without physical `loan_schedules` rows. |
| `src/services/setoranService.ts` (1117 L) | `calculateMemberCumulativeBills` (`GET /api/loans?member_id=...&status=ACTIVE`, `GET /api/loans/:id`), `processMemberPayment` (`POST /api/loans/repayments`). | Invalidate `'active_loans'` after `POST /api/loans/repayments` (`:1088`), mirroring `invalidateMasterCache('member_deposits')` at `:1083`. |
| `src/services/batchUpdateService.ts` (880 L) | `downloadBatchTemplate` (`GET /api/loans?status=ACTIVE`, `GET /api/loans/:id`), `executeBatchUpdate` (`POST /api/loans/repayments`). | Invalidate `'active_loans'` after loan batch updates (`:834-860`), mirroring `invalidateMasterCache('member_deposits')` at `:783`. |
| `src/services/salaryImportService.ts` (1185 L) | `exportPayrollBillingBySatkerExcel` (`GET /api/loans/matrix?year=...` at `:847`). | Compatible automatically once `/api/loans/matrix` synthesizes virtual `schedules` from Engine 1 `loans`. |
| `src/services/paidOffLoansReportService.ts` (1237 L) | `getPaidOffLoansReport` (`GET /api/reports/paid-off-loans`), self-heal `PATCH /api/loans/:id` (`:403,618`). | Compatible once `/api/reports/paid-off-loans` synthesizes virtual `loan_schedules` + `loan_repayments`. |

### 3.3 UI Pages & Modals Inventory
- `/admin/pengajuan-pinjaman` (`src/pages/admin/PengajuanPinjaman.tsx`, 1684 L): Uses `loanService` + `getActiveSameTypeLoanSummary`. Supports parallel loans of different `loan_type_code` & Top-Up same-type validation. Zero native `alert`/`confirm`/`prompt`.
- `/admin/approval-pinjaman` (`src/pages/admin/ApprovalPinjaman.tsx`, 1104 L): Calls `loanService.approveLoan` (`:271`), `loanService.rejectLoan` (`:274`), `POST /api/loans/revert-pending` (`:312`). Zero native `alert`/`confirm`/`prompt`. Should invalidate `'active_loans'` after `revert-pending`.
- `/admin/detail-pinjaman` (`src/pages/admin/DetailPinjaman.tsx`, 1080 L): Calls `loanService.paySchedule` (`:655`), `loanService.bulkSettleLoanInstallments` (`:682`). Zero native `alert`/`confirm`/`prompt`.
- `/admin/loan-matrix` (`src/pages/admin/LoanMatrix.tsx`, 2606 L): **1 native `alert()` found at `LoanMatrix.tsx:1016`** (`alert('Terjadi kesalahan saat memproses centang massal pinjaman.');`) — MUST be removed/replaced with `feedback.showToast` / inline error state! Also verify "Cancel Pembayaran" terminology (no "Gagal Debet" text found in loan UI).
- Modals: `src/components/loans/LoanDetailModal.tsx` (696 L), `src/components/loans/LoanScheduleModal.tsx` (1020 L), `src/components/loans/LoanSubsidiaryLedgerModal.tsx` (982 L). Zero native `alert`/`confirm`/`prompt`; all consume `loan_schedules` / `loan_repayments` returned by `GET /api/loans/:id` and `GET /api/loans/matrix`.

---

## 4. Existing Tests & Local E2E Methodology

### 4.1 Existing Loan & Sync Vitest Suites
- **Pure Engine**: `src/shared/engines/loanScheduleEngine.test.ts` (232 L — covers 200-month virtual schedule, parallel different types, FIFO payment, cancel payment, Top-Up settlement, monthly summary pruning).
- **Backend API**: `functions/api/loans/products.test.ts`, `functions/lib/syncVersion.test.ts`, `functions/api/sync/versions.test.ts`, `functions/api/sync/mutationHooks.test.ts`.
  - **New Backend Integration Test Needed**: `functions/api/loans/engine1Loans.test.ts` (mirroring `functions/api/deposits/engine2Deposits.test.ts`) testing `POST /api/loans`, `POST /api/loans/:id/approve` (normal + 200-month + parallel different types + Top-Up 1-row settlement & `uq_loans_active_member_type` ordering), `POST /api/loans/repayments` (single FIFO, `matrix_bulk_settle` consolidated `cash_flow`, `cancel_payment` + cash_flow decrement/delete + Top-Up cancel `409` guard), `GET /api/loans/matrix`, `GET /api/loans/:id`, `sync_versions('active_loans')` bump, and **0 `audit_logs` / 0 `loan_schedules` / 0 `loan_repayments` writes**.
- **Frontend Services & UI**:
  - `src/services/loanService.test.ts`
  - `src/services/loanMatrixService.test.ts`
  - `src/utils/masterSyncCache.test.ts` (update to cover `'active_loans'`)
  - `src/components/loans/LoanDetailModal.test.tsx`
  - `src/components/loans/LoanScheduleModal.test.tsx`
  - `src/pages/admin/LoanMatrix.test.tsx`
  - `src/utils/initialLoansParser.test.ts`, `src/utils/loanEligibility.test.ts`, `src/utils/loanTypesExcelHelper.test.ts`

### 4.2 Backfill Script & Local E2E Verification Pattern
- `scripts/backfill-three-engines.mjs:134-307` (`backfillLoans`): backfills `loans` Engine 1 columns with dirty-check `WHERE` and verifies `Mesin 1 (loans.remaining_principal)` diff = **`Rp 0`** against legacy `loans.sisa_pinjaman`.
- Local E2E Methodology (mirrored from `.gsd/phases/116/E2E-REPORT.md`):
  1. `npm run build` -> serve via `npx wrangler pages dev dist --local --port 8788` (targeting ONLY `siskop-db --local`, NEVER `--remote`).
  2. Snapshot baseline row counts (`audit_logs`, `loan_schedules`, `loan_repayments`, `loans`, `cash_flow`, `sync_versions('active_loans')`).
  3. Authenticate via real `POST /api/auth/login` with temporary synthetic admin.
  4. Run live HTTP E2E scenarios against `http://127.0.0.1:8788`:
     - **Scenario 1**: Pengajuan + Approval 200-bulan (verify 1 row in `loans`, **0** rows in `loan_schedules`, 1 `cash_flow` `out`, `sync_versions('active_loans')` +1, `GET /api/loans/:id` returns 200 virtual schedules with exact integer rounding on term 200).
     - **Scenario 2**: Paralel Beda Jenis (same member, 2nd active loan with different `loan_type_code` succeeds; same `loan_type_code` triggers Top-Up 1-row settlement closing old loan to `paid` in 1 range entry + opening new `active` loan without `uq_loans_active_member_type` error).
     - **Scenario 3**: Batch FIFO Repayment (`matrix_bulk_settle` / `batch_fifo`) across multiple loans -> 1 consolidated `cash_flow` row, `monthly_summary_json` & `yearly_summary_json` updated, `sync_versions('active_loans')` +1; then **Cancel Pembayaran** -> reverses `payment_history_json`, restores `remaining_principal`, decrements/deletes consolidated `cash_flow`, `sync_versions('active_loans')` +1.
     - **Scenario 4**: **0 `audit_logs` writes**, **0 `loan_schedules` writes**, **0 `loan_repayments` writes**.
  5. Clean up all synthetic fixtures, restore `sync_versions` / `dashboard_metrics` / `fiscal_monthly_summaries` to baseline, and run `node scripts/backfill-three-engines.mjs` to prove **Rp 0** reconciliation diff.
