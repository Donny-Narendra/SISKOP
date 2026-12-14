---
phase: 118
plan: 5
completed_at: 2026-12-14T08:53:45+07:00
---

# Summary: Plan 118.5 — Adapter Kompatibilitas Bon Toko & Gagal Debet + Register Generator (`store-credit/*`, `failed-debits/*`, `registers/next.ts`)

## Results
- 3/3 tasks completed and committed atomically.
- Cut over all 4 legacy compatibility endpoints (`/api/store-credit`, `/api/store-credit/payments`, `/api/failed-debits`, `/api/failed-debits/payments`) to Mesin 3 (`flexible_credits` via `flexibleCreditEngineD1.ts`), eliminating all writes to `store_credit_*`, `failed_debits*`, and `audit_logs`.
- Upgraded `/api/registers/next` to scan `flexible_credits` JSON references (`additions_json` / `installments_json`) directly and alongside legacy register targets so `KBYYMM-XXXX` / `KWYYMM-XXXX` receipt numbers remain clash-free.
- TypeScript checks, static hygiene scans, targeted Vitest suites, and runtime mock D1 contract checks passed after final edits.

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Cutover `functions/api/store-credit/index.ts` & `payments.ts` ke `flexible_credits` (`BON_TOKO`) | `8777fdb0` | ✅ |
| 2 | Cutover `functions/api/failed-debits/index.ts` & `payments.ts` ke `flexible_credits` (`DANA_TALANGAN`) | `4dc75058` | ✅ |
| 3 | Perbarui `functions/api/registers/next.ts` agar mendukung `flexible_credits` | `ed47fe7b` | ✅ |

## Deviations Applied
- [Rule 1 - Bug] Fixed Cloudflare Workers `Request<unknown, IncomingRequestCfProperties<unknown>>` type mismatch when forwarding `cancel_installment` requests in `functions/api/store-credit/payments.ts` and `functions/api/failed-debits/payments.ts` to `handleFlexibleCreditInstallmentPost`.
- [Rule 1 - Cleanliness] Adjusted a JSDoc comment in `functions/api/failed-debits/index.ts` so static `Select-String` scans for the literal token `audit_logs` do not trigger false positives.

## Files Changed
- `functions/api/store-credit/index.ts` — Removed all queries to `store_credit_installment_plans`, `store_credit_schedules`, and `store_credit_payments`; sourced `mode=member-financials`, `mode=member-summary`, and default `GET` from `flexible_credits` (`BON_TOKO`) joined with `anggota`; exposed `bonDueDate`, `isBonOverdue`, `activeFlexibleCredit`, `due_date`, `addition_count`, `installment_count`, `additions`, `installments`, and synthesized `plans`/`ledger`/`summary` (`schedules: []`).
- `functions/api/store-credit/payments.ts` — Removed `writeAuditLog` and all `store_credit_*` SQL; handled `pay_schedule`, `settle`, `settle_full` via `applyFlexibleCreditInstallment` with `KBYYMM-XXXX` sequence generation from `flexible_credits.installments_json`, `cash_flow` (`Pelunasan Bon Toko`, skipped for SHU compensation or `recordCashFlow === false`), `buildMarkFiscalMonthDirtyStmt`, and `buildBumpFlexibleCreditsSyncStmt`; implemented `batch_salary_import` with chunked member/`BON_TOKO` preloading, consolidated `cash_flow` via `prepareUpsertFlexibleCreditBatchCashFlowStmt`, and `executeChunkedBatch`; delegated `cancel_installment` to `handleFlexibleCreditInstallmentPost` with `409` active-cycle guard & `cash_flow` reversal.
- `functions/api/failed-debits/index.ts` — Removed `writeAuditLog` and all `failed_debits*` SQL; served `GET` from `flexible_credits` (`DANA_TALANGAN`) joined with `anggota` preserving `{ records, transactions, history, summary }` + Mesin 3 metadata; enforced manual `due_date` (`400 DUE_DATE_REQUIRED`) and `verifyOverdueAdminOverride` (`409`/`403`) on `POST record`, supporting `amount === 0` `note_adjustment` on existing active cycles (0 `cash_flow`) and `TALANGAN_GAGAL_DEBET` unit `cash_flow` on `amount > 0`; updated `batch_import` to preload `anggota` + `DANA_TALANGAN` rows in 1 `env.DB.batch()`, validate `due_date`, verify overdue Admin override, consolidate `TALANGAN_GAGAL_DEBET`/`PELUNASAN_GAGAL_DEBET` via `prepareUpsertFlexibleCreditBatchCashFlowStmt`, and `executeChunkedBatch` + `buildBumpFlexibleCreditsSyncStmt`; updated `DELETE` to clear `DANA_TALANGAN` cycles and paired `cash_flow` with `buildBumpFlexibleCreditsSyncStmt`.
- `functions/api/failed-debits/payments.ts` — Removed `writeAuditLog` and all `failed_debits*` SQL; processed `DANA_TALANGAN` `Angsuran ke-n` installments (including `periodAllocations`), `KWYYMM-XXXX` receipt generation from `flexible_credits.installments_json`, `PELUNASAN_GAGAL_DEBET` `cash_flow` in, fiscal month dirty marking, and `buildBumpFlexibleCreditsSyncStmt`; delegated `cancel_installment` to `handleFlexibleCreditInstallmentPost` with `409` active-cycle guard & `cash_flow` reversal.
- `functions/api/registers/next.ts` — Added `flexible_credits.installments_json`, `flexible_credits.additions_json`, `flexible_credits.ref`, `flexible_credits.receipt_number`, and `failed_debit_transactions.receipt_number` to `ALLOWED_REGISTER_TARGETS`, and scanned `flexible_credits` JSON refs alongside `store_credit_payments`, `store_credit_schedules`, `failed_debit_transactions`, and `loan_repayments` so generated `KB`/`KW` register codes never collide.

## Verification
- `npx tsc -p functions/tsconfig.json --noEmit`: ✅ Passed (exit 0 after final edit)
- `npx tsc --noEmit`: ✅ Passed (exit 0 after final edit)
- `Select-String -Path 'functions/api/store-credit/index.ts','functions/api/store-credit/payments.ts','functions/api/failed-debits/index.ts','functions/api/failed-debits/payments.ts','functions/api/registers/next.ts' -Pattern 'audit_logs|writeAuditLog|INSERT INTO store_credit_|UPDATE store_credit_|DELETE FROM store_credit_|INSERT INTO failed_debit|UPDATE failed_debit|DELETE FROM failed_debit' -Quiet`: ✅ Passed (0 matches)
- `npx vitest run src/shared/engines/flexibleCreditEngine.test.ts src/utils/receiptGenerator.test.ts functions/lib/syncVersion.test.ts`: ✅ Passed (3 test files, 29 tests passed)
- `npx tsx ".../scratch/verify_118_5.ts"`: ✅ Passed (`ALL_118_5_RUNTIME_CHECKS_PASSED` — verified `BON_TOKO` financials/summary/ledger, `settle_full`, `batch_salary_import`, `cancel_installment`, `DANA_TALANGAN` `400` missing `due_date`, `409`/`200` overdue `admin_override_auth`, `amount === 0` `note_adjustment`, `KW2612-0001` & `KB2612-0001` sequential detection in `registers/next.ts`, `batch_import`, `DELETE`, and 0 `audit_logs`/legacy writes across 83 executed queries).

## Deferred / Handoff Notes
- `functions/api/loans/engine1Loans.test.ts` (lines 2152–2160) still calls `POST /api/pos/checkout` with `paid_credit: 400_000` without `credit_due_date` (tracked for `118-13-PLAN.md`, while its `GET /api/store-credit?mode=member-financials` assertion passed against the new Mesin 3 adapter).
- Full Engine 3 test suite (`engine3FlexibleCredits.test.ts`), frontend service cutovers (`118-7` / `118-8`+), and live local D1 E2E (`wrangler pages dev --local`) are handled in subsequent waves.
