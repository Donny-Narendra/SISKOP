---
phase: 105
plan: 7
completed_at: 2026-12-06T14:45:00Z
---

# Phase 105 Plan 7 Summary: Savings Matrix Exporter, ComplianceMatrix Page & SavingsLedgerMatrixModal

**Status:** Complete
**Phase:** 105 — Pencabutan Total Dependensi Supabase, Sinkronisasi Migrasi D1 Cloud, dan Verifikasi Build Produksi SISKOP
**Plan:** 105-7 (Wave 3: Savings Matrix Exporter & Compliance UI)

## Tasks Completed (3/3)

1. **Task 1 — Migrate `savingsMatrixExporter.ts` and `savingsMatrixExporter.test.ts`** (`b7f4a765`)
   - Replaced `supabase` imports/queries in `src/utils/savingsMatrixExporter.ts` with `apiFetch` calls to `GET /api/members`, `GET /api/deposits/types`, `getRateTiers` (with `GET /api/deposits/rates?scope=tiers&deposit_type_code=...` fallback), and `GET /api/deposits?view=all`, grouping flat `transactions` by `member_deposit_id` while preserving all ExcelJS columns, dynamic Excel formulas, and conditional formatting rules.
   - Replaced `supabaseClient` mocks in `src/utils/savingsMatrixExporter.test.ts` with `apiFetch` mocks and `clearTierCache()` isolation in `beforeEach` (16/16 tests passing).

2. **Task 2 — Migrate `ComplianceMatrix.tsx` and `SavingsLedgerMatrixModal.tsx`** (`c836c10c`)
   - Migrated `src/pages/admin/ComplianceMatrix.tsx` from `supabaseClient` to `apiFetch`:
     - Updated `handleGlobalCheckAllUntilCurrentMonth` to load deposit types, accounts, and existing transactions via `GET /api/deposits?view=all`, preserve idempotency guards against non-opening transactions, sort batches deterministically (`memberNrp ASC -> depositTypeOrder -> year/month ASC`) with sequential `+10ms` `created_at` timestamps, and submit atomic deposit + cash flow batches via `POST /api/deposits/transactions` (splitting batches whenever multiple unprovisioned items share the same `(memberId, depositTypeId)` so newly created `member_deposit_id`s are reused cleanly).
     - Updated `fetchComplianceMatrixData` to fetch annual totals via `GET /api/deposits?view=transactions&period_year=${yearNum}`.
     - Removed `isBulkPostgrestColumnError` PostgREST helper.
   - Migrated `src/components/compliance/SavingsLedgerMatrixModal.tsx` from `supabaseClient` to `apiFetch`:
     - Loaded fallback member join date via `GET /api/members/${encodeURIComponent(memberId)}`, deposit types via `GET /api/deposits/types`, and accounts + transactions via `GET /api/deposits?view=all&member_id=${encodeURIComponent(memberId)}` grouped by `member_deposit_id`.

3. **Task 3 — Update `ComplianceMatrix.test.tsx` and `SavingsLedgerMatrixModal.test.tsx`** (`03be4d1d`)
   - Removed `supabaseClient` imports and mocks from `src/pages/admin/ComplianceMatrix.test.tsx` and `src/components/compliance/SavingsLedgerMatrixModal.test.tsx`, replacing them with structured `apiFetch` mocks for `/api/deposits?view=all`, `/api/deposits?view=transactions`, `/api/deposits/transactions`, `/api/deposits/import`, `/api/deposits/types`, `/api/deposits/rates`, and `/api/members/:id`.
   - Updated `Database Synchronization Calls` in `SavingsLedgerMatrixModal.test.tsx` to exercise `saveMonthDepositWithEvidence`, `cancelMonthDepositWithReason`, and `/api/deposits/import` (`matrix_overwrite`) against `apiFetch`.
   - Added unit coverage in `ComplianceMatrix.test.tsx` verifying batch splitting & `member_deposit_id` reuse for unprovisioned accounts.

## Deviations Applied

- **[Rule 1 - Bug] Fixed date-sensitive rolling 12-month header assertion in `src/pages/admin/ComplianceMatrix.test.tsx`:** The test `'renders dynamic rolling 12-month headers with Bln-YY labels and current month highlight'` hardcoded `'Des-25'` and `'Nov-26'`, which failed once the system clock entered December 2026 (`Jan-26`..`Des-26`). Updated the test to derive expected labels dynamically via `getRolling12MonthRange(now.getFullYear(), now.getMonth() + 1)` and `initialYear={String(now.getFullYear())}`.

## Deferred

- **`functions/api/deposits/transactions.ts` multi-item unprovisioned account map (out of plan scope):** In `functions/api/deposits/transactions.ts` (lines 390, 416–432), `createdAccounts` is a `Set<string>` rather than a `Map<string, string>`. If two entries in a single `POST /api/deposits/transactions` `items` batch omit `member_deposit_id` for the same not-yet-existing `(member_id, deposit_type_id)`, the second entry generates a fresh UUID that is not inserted into `member_deposits`. `ComplianceMatrix.tsx` avoids triggering this by flushing the batch before any duplicate unprovisioned pair, and fixing `createdAccounts` in `functions/api/deposits/transactions.ts` is deferred as out-of-scope for Plan 105-7.
- Note: `src/pages/admin/ComplianceMatrix.tsx` continues to import `getTraceBackDepositRows` from `src/services/cashFlowAuditService.ts` (which is scheduled for migration in Wave 4).

## Files Changed

- `src/utils/savingsMatrixExporter.ts` — Migrated member, deposit type, rate tier, and deposit account/transaction reads to `apiFetch`.
- `src/utils/savingsMatrixExporter.test.ts` — Migrated mocks from `supabaseClient` to `apiFetch`.
- `src/pages/admin/ComplianceMatrix.tsx` — Migrated `handleGlobalCheckAllUntilCurrentMonth` and `fetchComplianceMatrixData` to `apiFetch`.
- `src/pages/admin/ComplianceMatrix.test.tsx` — Migrated mocks/assertions to `apiFetch`, added batch-split reuse test, fixed rolling 12-month header test.
- `src/components/compliance/SavingsLedgerMatrixModal.tsx` — Migrated modal data initialization queries to `apiFetch`.
- `src/components/compliance/SavingsLedgerMatrixModal.test.tsx` — Migrated mocks and DB sync tests to `apiFetch`.

## Verification

All checks run after final code and test edits:

- `Select-String -Path "src/utils/savingsMatrixExporter.ts","src/utils/savingsMatrixExporter.test.ts","src/pages/admin/ComplianceMatrix.tsx","src/pages/admin/ComplianceMatrix.test.tsx","src/components/compliance/SavingsLedgerMatrixModal.tsx","src/components/compliance/SavingsLedgerMatrixModal.test.tsx" -Pattern "supabase|postgrest|Postgrest"` -> **0 matches (exit code 0)**
- `npm run typecheck` (`tsc --noEmit`) -> **Passed (exit code 0)**
- `npx vitest run src/utils/savingsMatrixExporter.test.ts src/pages/admin/ComplianceMatrix.test.tsx src/components/compliance/SavingsLedgerMatrixModal.test.tsx` -> **Passed (3 test files, 120/120 tests passed: 16 in `savingsMatrixExporter.test.ts`, 40 in `SavingsLedgerMatrixModal.test.tsx`, 64 in `ComplianceMatrix.test.tsx`)**
