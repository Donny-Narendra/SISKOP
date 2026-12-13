# Phase 116 Research — Cutover Mesin 2: Simpanan (`member_deposits`)

> **Mode:** `research` (Level 2)  
> **Scope:** Backend deposit & POS APIs, `depositSummaryEngine.ts`, `masterSyncCache.ts` & frontend services, UI pages/components, existing test suites, and Phase 1 schema/roadmap contract.

---

## 1. Schema & Roadmap Contract (`.gsd/THREE_ENGINE_ROADMAP.md` & `migrations/0017_three_engine_schema_expand.sql`)

### `deposit_types` Expansion (`migrations/0017_three_engine_schema_expand.sql:46-58`)
- `usage_mode TEXT NOT NULL DEFAULT 'TIDAK_DITARIK' CHECK (usage_mode IN ('TIDAK_DITARIK', 'KHUSUS_BELANJA_POS', 'PENCAIRAN_MASSAL'))`
- Seeded values:
  - `UPPER(code) = 'BELANJA'` -> `'KHUSUS_BELANJA_POS'` (`:50-53`)
  - `UPPER(code) = 'LEBARAN'` -> `'PENCAIRAN_MASSAL'` (`:55-58`)
  - Default (`POKOK`, `WAJIB`, etc.) -> `'TIDAK_DITARIK'` (`:46`)

### `member_deposits` Expansion (`migrations/0017_three_engine_schema_expand.sql:60-70`)
- `deposit_type_code TEXT`
- `total_in_all_time INTEGER NOT NULL DEFAULT 0`
- `total_out_all_time INTEGER NOT NULL DEFAULT 0`
- `last_paid_period TEXT` (format `YYYY-MM`)
- `custom_monthly_rate INTEGER`
- `status TEXT NOT NULL DEFAULT 'ACTIVE'` (`'ACTIVE' | 'CLOSED'`)
- `monthly_summary_json TEXT NOT NULL DEFAULT '{}'`
- `yearly_summary_json TEXT NOT NULL DEFAULT '{}'`
- Index: `idx_member_deposits_member_type_code ON member_deposits (member_id, deposit_type_code)` (`:69-70`)

### `sync_versions` Seed (`migrations/0017_three_engine_schema_expand.sql:136-139`)
- `'member_deposits'` already seeded at version `1`, and whitelisted in `functions/lib/syncVersion.ts:13,23` (`ALLOWED_SYNC_TABLES`) and served by `GET /api/sync/versions` (`functions/api/sync/versions.ts:20-59`).

### JSON Shapes & Pure Engine (`src/shared/engines/depositSummaryEngine.ts`)
- `DepositUsageMode`: `'TIDAK_DITARIK' | 'KHUSUS_BELANJA_POS' | 'PENCAIRAN_MASSAL'` (`:15`)
- `DepositMonthlySummaryBucket` (`:17-23`): `{ in: number; out: number; end_bal: number; paid: boolean; refs?: string[] }` keyed by `YYYY-MM`
- `DepositYearlySummaryBucket` (`:25-30`): `{ in: number; out: number; end_bal: number; paid_months: number }` keyed by `YYYY`
- Exported pure functions:
  - `rebuildDepositSummaries(deposit)` (`:76-139`) — chronological `end_bal` relay, totals, `last_paid_period`, `yearly_summary`.
  - `createDepositEngineState(input)` (`:144-165`)
  - `applyDepositIn(deposit, { amount, periodKey, ref?, marksCompliancePaid? })` (`:170-208`)
  - `cancelDepositPayment(deposit, { periodKey, amount, ref? })` (`:215-259`) — terminology: "cancel pembayaran".
  - `applyPosBelanjaSpend(deposit, amount, periodKey, ref?)` (`:266-317`) — enforces `KHUSUS_BELANJA_POS`, decreases `balance`, adds `out`, preserves `paid` flag.
  - `applyLebaranMassPayout(deposit, periodKey, payoutDate, ref)` (`:323-374`) — enforces `PENCAIRAN_MASSAL`, pays out 100% (`balance -> 0`).
  - `cancelLebaranPayout(deposit, periodKey, payoutAmount, ref)` (`:380-420`) — restores exact pre-payout balance & relays summaries.

### Non-Negotiable Constraints (`.gsd/THREE_ENGINE_ROADMAP.md:9-17, 30-37`)
1. **0 queries & 0 writes to `audit_logs`** on all new/modified endpoints.
2. **`--local` ONLY** for D1 commands.
3. **Read-only archive for `deposit_transactions`**: no `DROP TABLE`, 0 routine writes after cutover.
4. **Terminology**: `"cancel pembayaran"` (never `"gagal debet"`) for savings batch cancellation.
5. **`BELANJA` (`KHUSUS_BELANJA_POS`)**: blocked from regular cash withdrawal; POS spend = 0 `cash_flow` rows + atomic `WHERE id = ? AND balance >= ?` + NO `sync_versions('member_deposits')` bump.
6. **`LEBARAN` (`PENCAIRAN_MASSAL`)**: 100% mass payout (`balance -> 0`) + 1 consolidated `cash_flow` row + cancel payout support.

---

## 2. Backend API Audit (`functions/api/deposits/*`, `functions/api/pos/checkout.ts`, `functions/lib/*`)

### Shared Helpers
- `functions/lib/d1Helpers.ts`:
  - `executeChunkedBatch(db, statements, chunkSize = 40)` (`:6-25`)
  - `getEffectivePeriodDateIso(periodYear, periodMonth)` (`:31-43`)
  - `getTodayJakartaIso(now?)` (`:48-68`)
  - `toIntRupiah(value, fallback = 0)` (`:73-88`)
  - `parseJsonBody(request)` (`:100-110`)
- `functions/lib/syncVersion.ts`:
  - `bumpSyncVersionStmt(db, tableName)` (`:79-87`) — returns `D1PreparedStatement` for `db.batch([...])`.
  - `bumpSyncVersion(db, tableName)` (`:93-102`) — non-throwing `.run()`.

### Exact Files & Current Gaps

| File | Methods | Current `deposit_transactions` | Current `cash_flow` | Current `audit_logs` | Current `sync_versions` | Gaps for Phase 116 Cutover |
|---|---|---|---|---|---|---|
| `functions/api/deposits/index.ts` (189 lines) | `GET` (`?view=all\|accounts\|transactions\|matrix`, `member_id`, `deposit_type_id`, `period_year`, `period_month`, `start_date`, `end_date`) | Reads `deposit_transactions` (`:150`) | None | None | None | Does NOT return `dt.usage_mode`, `md.deposit_type_code`, `md.total_in_all_time`, `md.total_out_all_time`, `md.last_paid_period`, `md.custom_monthly_rate`, `md.status`, `md.monthly_summary_json`, `md.yearly_summary_json` (`:44-93`, `:167-179`). Needs `status = 'ACTIVE'` filter option for cache sync. |
| `functions/api/deposits/types.ts` (280 lines) | `GET`, `POST`, `PUT`, `PATCH`, `DELETE` | `DELETE` counts `deposit_transactions` (`:242`) | None | `writeAuditLog` in `POST` (`:111`), `PUT`/`PATCH` (`:190`); none in `DELETE` | Bumps `deposit_types` in `POST` (`:103`), `PUT`/`PATCH` (`:183`), `DELETE` (`:269`) | Must add `usage_mode` to `SELECT`, `INSERT`, `UPDATE`, `formatDepositType` (`:7-31,47,96,175`). Must remove `writeAuditLog` (`:1,111,190`). |
| `functions/api/deposits/transactions.ts` (937 lines) | `POST` (withdrawal `:236-383`, deposit single/batch `:388-679`), `DELETE` (`:707-937`) | Writes `INSERT INTO deposit_transactions` (`:293,557`), `DELETE` (`:538,881`), queries (`:510,631,793`) | Writes 1 `cash_flow` per tx (`:317,585`), deletes on replace/cancel (`:537,880`) | `writeAuditLog` in withdrawal (`:347`), deposit (`:659`), `DELETE` (`:902`) | **None** (never bumps `member_deposits`) | Must stop writing to `deposit_transactions`; update `member_deposits` via `depositSummaryEngine` (`applyDepositIn` / `cancelDepositPayment` / withdrawal); block `KHUSUS_BELANJA_POS` & `TIDAK_DITARIK` from regular withdrawal; consolidate batch `cash_flow` (or 1 row per batch/cancel); bump `sync_versions('member_deposits')`; remove all `writeAuditLog`. |
| `functions/api/deposits/import.ts` (1227 lines) | `POST` (`mode`: `opening_balance_sync` `:249`, `matrix_overwrite` `:583`, `salary_deduction` / `opening_balance` `:1043`) | Writes & deletes `deposit_transactions` (`:482,507,852,898,936,957,1155`) | Writes/deletes `cash_flow` (`:459,851,897,931,984,1182`) | None | Bumps `deposit_types` (`:339`) only; **no** `member_deposits` bump | Must stop writing to `deposit_transactions`; update `member_deposits` JSON summaries via `depositSummaryEngine` + `executeChunkedBatch`; consolidate `cash_flow`; bump `sync_versions('member_deposits')`. |
| `functions/api/deposits/lebaran-cycles.ts` (1401 lines) | `GET` (`simulation`, `list`, `last_completed`, `recipients`), `POST` (`create_draft`, `add_historical`, `record_manual`), `PUT`/`PATCH` (`handleRejectCycle` `:1264-1347`), `DELETE` (`:1352-1401`) | `computeLebaranSimulation` reads `deposit_transactions` (`:515`) | None directly | `writeAuditLog` at `:965,1057,1138,1242,1329,1387` | None | `computeLebaranSimulation` (`:486-560`) should compute 100% from `member_deposits.balance` where `dt.usage_mode = 'PENCAIRAN_MASSAL'` (and active `anggota`). `handleRejectCycle` rejects `COMPLETED` (`:1294-1299`) — needs dedicated **cancel payout** endpoint/action for `COMPLETED` cycles. Remove all `writeAuditLog`. |
| `functions/api/deposits/lebaran-cycles/execute.ts` (300 lines) | `POST` | Writes `INSERT INTO deposit_transactions` (`:126`) & recalculates balance from `deposit_transactions` (`:155`) | Deletes old (`:189`), inserts **1 consolidated** `cash_flow` (`:206-219`) | `writeAuditLog` (`:265`) | **None** | Must stop writing to `deposit_transactions`; use `applyLebaranMassPayout` to set `balance = 0` + update `total_out_all_time`, `monthly_summary_json`, `yearly_summary_json`; keep 1 consolidated `cash_flow` row; bump `sync_versions('member_deposits')`; remove `writeAuditLog`. |
| `functions/api/deposits/lebaran-cycles/replay.ts` (323 lines) | `POST` | Deletes & re-inserts `deposit_transactions` (`:66,115,211`) | None | `writeAuditLog` (`:293`) | None | Legacy replay tied to `deposit_transactions`; remove `writeAuditLog` if touched (or deprecate/adapt). |
| `functions/api/deposits/rates.ts` (689 lines) | `GET`, `POST`, `PUT`, `PATCH`, `DELETE` | None | None | `writeAuditLog` at `:239,331,477,566,640,669` | Bumps `savings_rate_tiers` (`:228,466,637`) | If `custom_monthly_rate` on `member_deposits` is synced from member rates, remove `writeAuditLog` on any modified paths. |
| `functions/api/pos/checkout.ts` (861 lines) | `POST` (`:106`) | Writes `INSERT INTO deposit_transactions` (`:629-655`) | Inserts `cash_flow` ONLY when `effectivePaidCash > 0` (`:591-615`) -> **already 0 `cash_flow` rows for POS Belanja** | `writeAuditLog` (`:818-837`) | **None** (matches constraint: NO `member_deposits` bump on POS spend) | Pre-query (`:300-307`) must also fetch `usage_mode`, `deposit_type_code`, `total_in_all_time`, `total_out_all_time`, `last_paid_period`, `custom_monthly_rate`, `status`, `monthly_summary_json`, `yearly_summary_json`. Must compute next JSON via `applyPosBelanjaSpend`, execute atomic `UPDATE member_deposits SET balance = balance - ?, total_out_all_time = ?, monthly_summary_json = ?, yearly_summary_json = ?, updated_at = ? WHERE id = ? AND balance >= ?` (checking `changes === 0` -> 409), **stop writing** `deposit_transactions` (`:629-655`), and **remove** `writeAuditLog` (`:1,818-837`). |
| `functions/api/store-credit/index.ts` | `GET ?mode=member-financials&member_id=...` (`:241-306`) | None | None | N/A | N/A | Already reads `belanjaBalance` directly from `member_deposits.balance` (`:262,285,295`). |

---

## 3. Frontend Cache & Services Audit

### `src/utils/masterSyncCache.ts` (614 lines)
- `SyncMasterTable` (`:10-15`) currently ONLY allows 5 tables: `'anggota' | 'deposit_types' | 'loan_types' | 'products' | 'savings_rate_tiers'`.
  - **Gap:** Must add `'member_deposits'` (and optionally `'active_loans' | 'flexible_credits'` to match `functions/lib/syncVersion.ts:6-14`).
- `loadSyncedMasterData<T>(options)` (`:472-536`): checks `VERSION_CHECK_COOLDOWN_MS` (15s), fetches `/api/sync/versions?tables=...`, compares IndexedDB/memory cached version, falls back to `fetcher()` if stale or version unavailable.
- `patchCachedMasterData<T>(tableName, updater, overrideVersion?)` (`:542-576`): patches existing IndexedDB + memory entry in place without a network fetch; returns `null` if no cached entry exists yet. Ready for in-place patching after POS Belanja spend or single-member deposit mutations!
- `invalidateMasterCache(tableName)` (`:581-593`): deletes single table from IndexedDB + memory.

### Service Inventory (`src/services/`)
- **Does NOT exist:** `src/services/depositService.ts` (absent; deposit CRUD lives in `depositManagementService.ts`).
- **Existing deposit-related services:**
  1. `src/services/depositManagementService.ts`:
     - Exports: `getDepositTypes` (`:85`, uses `loadSyncedMasterData('deposit_types')`), `addDepositType` (`:140`), `updateDepositType` (`:151`), `deleteDepositType` (`:162`), `bulkImportDepositTypes` (`:187`), `getMemberDeposits` (`:209`), `ensureMandatoryDepositsAndEnroll` (`:217`), `getMemberDepositBills` (`:222`), `addDepositTransaction` (`:282`), `getMonthlyDepositCommitments` (`:328`).
     - Calls: `/api/deposits/types`, `/api/deposits?view=accounts`, `/api/deposits?view=all`, `/api/deposits/transactions`.
     - **Gap:** Add `usage_mode` to `DepositType` interface & CRUD payloads; add `getSyncedActiveMemberDeposits()` using `loadSyncedMasterData('member_deposits')` + `patchCachedMasterData('member_deposits', ...)` / `invalidateMasterCache('member_deposits')`.
  2. `src/services/koperasiService.ts`:
     - Exports: `batchUpdateMemberSatker` (`:84`), `saveTransaction` (`:276` -> `/api/pos/checkout`), product/category/loan CRUD. Uses `loadSyncedMasterData` / `invalidateMasterCache` for `anggota`, `products`, `loan_types`.
  3. `src/services/complianceService.ts`:
     - Exports: `fetchAllPaged` (`:34`), `matchDepositType` (`:144`), `getSavingsComplianceAvailableYears` (`:167`), `parseCutoffDateInfo` (`:419`), `resolveCutoffDateInfo` (`:456`), `getRolling12MonthRange` (`:513`), `getRolling12Months` (`:534`), `getComplianceMatrixData` (`:623`), `importSavingsMatrixLedger` (`:1544`), `payMemberPrincipalSavings` (`:1915`).
     - Calls: `/api/deposits?view=all`, `/api/deposits?view=accounts`, `/api/deposits?view=transactions`, `/api/deposits/types`, `/api/deposits/rates`, `/api/deposits/import`, `/api/deposits/transactions`.
     - **Gap:** `getComplianceMatrixData` currently relies on `transactions` from `deposit_transactions`; must read `monthly_summary_json` / `yearly_summary_json` from synced `member_deposits` (with archive fallback if needed).
  4. `src/services/savingsMatrixService.ts`:
     - Exports: `reconcileSingleMemberDeposit` (`:734`), `bulkCheckAllUpToCurrentMonth` (`:1201`), `recordMatrixCancellationReversalsForTxs` (`:1597`), `insertMatrixDepositCashFlowRow` (`:1661`), `saveMonthDepositWithEvidence` (`:1709`), `cancelMonthDepositWithReason` (`:1766`), `getMonthAuditHistory` (`:1868`), `getSavingsDiscrepancyBreakdown` (`:2077`).
     - Calls: `/api/deposits?view=all`, `/api/deposits?view=accounts`, `/api/deposits?view=transactions`, `/api/deposits/rates`, `/api/deposits/import`, `POST` & `DELETE /api/deposits/transactions`.
     - **Gap:** `getMonthAuditHistory` (`:1847,1868`) references `audit_logs` — must not query `audit_logs` in new/modified paths. `cancelMonthDepositWithReason` (`:1766`) calls `DELETE /api/deposits/transactions` and must support `member_deposit_id + period_year + period_month` against `monthly_summary_json` + invalidate/patch `member_deposits` cache.
  5. `src/services/setoranService.ts`:
     - Exports: `calculateMemberCumulativeBills` (`:296`), `processMemberPayment` (`:760`), plus helpers.
     - Calls: `GET /api/deposits?view=all&member_id=...` (`:373`), `POST /api/deposits/transactions` (`:1039`).
  6. `src/services/savingsBillingService.ts`:
     - Exports: `getAggregateSavingsBills` (`:283`), `paySavingsBillArrears` (`:689`).
     - Calls: `GET /api/deposits?view=all` (`:300`), `POST /api/deposits/transactions` (`:841`).
  7. `src/services/batchUpdateService.ts`:
     - Exports: `buildSavingsTemplateRows` (`:113`), `generateSavingsBatchTemplate` (`:305`), `downloadBatchTemplate` (`:404`), `parseBatchUpdateFile` (`:496`), `executeBatchUpdate` (`:631`).
     - Calls: `GET /api/deposits?view=all` (`:334`), `GET /api/deposits?view=accounts` (`:521`), `POST /api/deposits/import` (`:692`).
  8. `src/services/salaryImportService.ts`:
     - Exports: `applySalaryReconciliation` (`:487`), `confirmSalaryReconciliation` (`:640`), `exportPayrollBillingBySatkerExcel` (`:795`).
     - Calls: `GET /api/deposits/types` (`:827`), `GET /api/deposits?view=transactions&period_year=...` (`:833`). Uses `invalidateMasterCache('anggota')`.
  9. `src/services/posCheckoutService.ts`:
     - Exports: `resolvePosTransactionDate` (`:33`), `processCheckout` (`:68`).
     - Calls: `POST /api/pos/checkout` (`:114`). Validates `payload.paidDeposit > financials.belanjaBalance` (`:84`).
     - **Note:** After POS checkout with `paidDeposit > 0`, should patch local `member_deposits` cache in place (`patchCachedMasterData`) if cached, WITHOUT bumping server `sync_versions`.
  10. `src/services/posCreditService.ts`:
      - Exports: `getMemberFinancials(memberId)` (`:9-28`) -> calls `GET /api/store-credit?mode=member-financials&member_id=...` (`:19`).
  11. `src/services/withdrawal.service.ts`:
      - Exports: `getWithdrawableSavings` (`:41`), `getLockedSavings` (`:59`), `withdrawSavings` (`:95`).
      - **Gap:** `getWithdrawableSavings` (`:49`) filters ONLY by `acc.deposit_types?.can_be_withdrawn && balance > 0` — does NOT block `usage_mode === 'KHUSUS_BELANJA_POS'` (`BELANJA`)! `getLockedSavings` (`:67`) filters ONLY by `!t.can_be_withdrawn` — must also classify `KHUSUS_BELANJA_POS` as locked from regular cash withdrawal.
  12. `src/services/bulkWithdrawalService.ts`:
      - Exports: `simulateLebaranDisbursement` (`:414`), `createDisbursementDraft` (`:454`), `approveAndExecuteDisbursement` (`:487`), `rejectDisbursementDraft` (`:528`), `getLebaranDisbursementCycles` (`:556`), `getLastCompletedLebaranCycle` (`:578`), `getCycleRecipients` (`:595`), `executeReplayAllCycles` (`:727`), etc.
      - **Gap:** Needs `cancelCompletedDisbursement(cycleId, reason?)` calling the new cancel-payout endpoint + invalidating `member_deposits` cache.

---

## 4. UI Pages & Components Audit

1. **`src/pages/admin/ManajemenProdukSimpanPinjam.tsx`**:
   - Currently manages `can_be_withdrawn` checkbox (`:195,210,303,656,695,1314-1315`) and Excel column `bisa_ditarik` (`:861,953,971`).
   - **Gap:** No `usage_mode` selector (`TIDAK_DITARIK`, `KHUSUS_BELANJA_POS`, `PENCAIRAN_MASSAL`) or badge in table/form yet.

2. **`src/pages/admin/ComplianceMatrix.tsx`** & **`src/components/compliance/SavingsLedgerMatrixModal.tsx`**:
   - **Terminology check:** **0 occurrences** of `"Gagal Debet"` / `"gagal debet"` in `ComplianceMatrix.tsx`, `SavingsLedgerMatrixModal.tsx`, `SetoranPage.tsx`, `TerimaSetoran.tsx`, `savingsMatrixService.ts`, or `complianceService.ts`!
   - `SavingsLedgerMatrixModal.tsx` currently uses `"Konfirmasi Pembatalan Setoran"` (`:1545`) and `"Konfirmasi Pembatalan"` (`:1613`), which aligns with `"cancel pembayaran"` (can tighten copy to explicitly say `"Cancel Pembayaran"` and remove the mention of `"Jejak Audit (Audit Logs)"` at `:1566` since `audit_logs` is zero-write!).

3. **`src/pages/admin/SetoranPage.tsx`** & **`src/pages/admin/TerimaSetoran.tsx`**:
   - `TerimaSetoran.tsx:1` is a 1-line re-export of `SetoranPage.tsx`.
   - `SetoranPage.tsx` uses `calculateMemberCumulativeBills` and `processMemberPayment` from `setoranService.ts`.

4. **`src/pages/admin/PenarikanSimpanan.tsx`** & **`src/pages/admin/penarikan-simpanan/`**:
   - `PenarikanSimpanan.tsx:1-3` is a 3-line re-export of `./penarikan-simpanan` (`index.tsx`).
   - `penarikan-simpanan/index.tsx` has 3 tabs (`:27`): `'regular'` (individual withdrawal using `getWithdrawableSavings`, `getLockedSavings`, `withdrawSavings`), `'bulk_lebaran'` (`BulkLebaranTab.tsx` + `BulkDisbursementConfirmModal.tsx`), and `'lebaran_dates'` (`LebaranDatesTab.tsx` + `CycleRecipientsModal.tsx`).
   - `BulkLebaranTab.tsx` & `BulkDisbursementConfirmModal.tsx:101,132` already frame mass payout as 100% -> Rp 0 (`REQUIRED_CONFIRM_PHRASE = 'CAIRKAN LEBARAN'`).
   - `LebaranDatesTab.tsx` displays completed/rejected cycles history and recipients (`CycleRecipientsModal`) — natural place to add **Cancel Pencairan** button/modal for `COMPLETED` cycles.

5. **`src/pages/pos/index.tsx`** & **`src/components/pos/`**:
   - `BELANJA` balance (`belanjaBalance`) is fetched via `posCreditService.getMemberFinancials(memberId)` -> `GET /api/store-credit?mode=member-financials&member_id=...` (`src/services/posCreditService.ts:18-21`), which reads `member_deposits.balance` directly (`functions/api/store-credit/index.ts:262,285,295`).
   - Displayed in `PosMemberSearch.tsx:243-246`, `MemberCreditBadge.tsx:36-37`, and `SplitPaymentModal.tsx:709` (clamped by `clampDepositInput`).
   - Checkout submits via `posCheckoutService.processCheckout` -> `POST /api/pos/checkout`.

---

## 5. Existing Unit Tests Inventory

| Test File | Existing Tests | Phase 116 Impact |
|---|---|---|
| `src/shared/engines/depositSummaryEngine.test.ts` | 3 | Expand edge-case coverage (multi-year relay, partial cancel, zero-balance guard, POS spend preserving `paid: true`, Lebaran payout + cancel round-trip). |
| `src/utils/masterSyncCache.test.ts` | 24 | Add tests for `member_deposits` table key & `patchCachedMasterData('member_deposits', ...)` in-place patching. |
| `functions/api/sync/mutationHooks.test.ts` | 12 | Add assertions for `member_deposits` bump on deposit/cancel/Lebaran mutations and **NO bump** on POS Belanja checkout. |
| `src/services/depositManagementService.test.ts` | 9 | Update for `usage_mode` field + `getSyncedActiveMemberDeposits` cache sync. |
| `src/services/posCheckoutService.test.ts` | 14 | Verify in-place cache patch on POS Belanja spend (if added) & no regression. |
| `src/services/bulkWithdrawalService.test.ts` | 24 | Add tests for `cancelCompletedDisbursement` (cancel payout). |
| `src/services/savingsWithdrawalService.test.ts` | 5 | Verify `KHUSUS_BELANJA_POS` (`BELANJA`) is blocked from regular cash withdrawal. |
| `src/services/complianceService.test.ts` | 48 | Update mocks/assertions if `getComplianceMatrixData` switches to `member_deposits.monthly_summary_json`. |
| `src/services/savingsMatrixService.test.ts` | 41 | Update cancel/save tests for `member_deposits` Engine 2 + zero `audit_logs` queries. |
| `src/services/savingsMatrixService.lebaran.test.ts` | 8 | Verify Lebaran compliance behavior with `monthly_summary_json`. |
| `src/services/setoranService.test.ts` | 14 | Verify payment submission with Engine 2 payload & cache invalidation. |
| `src/services/savingsBillingService.test.ts` | 14 | Verify aggregate bills & arrears payment with Engine 2. |
| `src/services/batchUpdateService.test.ts` | 17 | Verify batch import calls & cache invalidation. |
| **UI Tests** (`ComplianceMatrix.test.tsx`, `SavingsLedgerMatrixModal.test.tsx`, `ManajemenProdukSimpanPinjam.test.tsx`, `BulkLebaranTab.test.tsx`, `LebaranDatesTab.test.tsx`, `penarikan-simpanan/index.test.tsx`, `SetoranPage.test.tsx`, `pos/index.test.tsx`) | Multiple | Update `ManajemenProdukSimpanPinjam.test.tsx` (`usage_mode`), `SavingsLedgerMatrixModal.test.tsx` (remove `audit_logs` text / verify "Cancel Pembayaran"), `LebaranDatesTab.test.tsx` (cancel payout button), `penarikan-simpanan/index.test.tsx` (`BELANJA` blocked). |
| **New Backend Unit Tests to Add** | 0 currently under `functions/api/deposits/` or `functions/api/pos/` | Add Vitest suites for `functions/api/deposits/types.ts`, `transactions.ts`, `lebaran-cycles/execute.ts` (+ cancel payout), and `functions/api/pos/checkout.ts` verifying: 0 `audit_logs` writes, 0 `deposit_transactions` writes, atomic `WHERE id = ? AND balance >= ?`, `BELANJA` withdrawal block, 0 `cash_flow` on POS Belanja, 1 consolidated `cash_flow` on Lebaran payout, and `sync_versions` rules. |

---

## 6. Unknowns / Items to Verify During Planning
- Whether `functions/api/deposits/lebaran-cycles/replay.ts` and `src/services/shoppingSavingsLedgerService.ts` (`BukuBesarBelanja.tsx`) still need read-only fallback to archived `deposit_transactions` for pre-cutover itemized POS invoices (since `monthly_summary_json` stores monthly aggregates + `refs[]`, while `sales` table stores itemized POS Belanja transactions with `paid_deposit > 0`).
- Whether `src/services/savingsWithdrawalService.ts` is still imported by any active page or superseded by `src/services/withdrawal.service.ts` (not grepped for callers).
