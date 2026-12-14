---
phase: 118
plan: 4
completed_at: 2026-12-14T08:47:18+07:00
---

# Summary: Plan 118.4 — POS Checkout Cutover (`functions/api/pos/checkout.ts` & `sales/[id].ts`)

## Results
- 2/2 tasks completed and committed atomically.
- Cut over `POST /api/pos/checkout` (`paid_credit > 0`) from legacy `store_credit_*` tables & monthly tenor scheduling to Mesin 3 (`flexible_credits` with `credit_type = 'BON_TOKO'`).
- Enriched `GET /api/pos/sales/[id]` with `credit_due_date` extracted from the matching `BON_TOKO` entry in `flexible_credits.additions_json` without touching `store_credit_*` or `audit_logs`.
- All TypeScript checks, static hygiene scans, POS/retail Vitest suites, and runtime mock D1 checks passed after final edits.

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Cutover `functions/api/pos/checkout.ts` bagian `paid_credit > 0` ke Mesin 3 (`BON_TOKO`) | `7cef00bc` | ✅ |
| 2 | Perbarui `functions/api/pos/sales/[id].ts` untuk metadata `credit_due_date` dari `flexible_credits` | `d76a2029` | ✅ |

## Deviations Applied
None — executed as planned.

## Files Changed
- `functions/api/pos/checkout.ts` — Removed all `store_credit_installment_plans`, `store_credit_schedules`, and `store_credit_payments` queries/writes; enforced required manual `credit_due_date` (`YYYY-MM-DD` via `body.credit_due_date ?? body.creditDueDate ?? body.due_date`, returning `400 DUE_DATE_REQUIRED` when missing/invalid); queried active `BON_TOKO` cycle via `findActiveFlexibleCredit(env.DB, memberId, 'BON_TOKO')` in parallel with `loans` and `member_deposits`; preserved safe THP credit limit check + `bypass_credit_limit` for Admin; enforced overdue Admin override via `verifyOverdueAdminOverride` returning `409 OVERDUE_ADMIN_APPROVAL_REQUIRED` (`remaining_balance`, `due_date`) or `403 INVALID_ADMIN_OVERRIDE_CREDENTIALS` without altering session state; created or accumulated `BON_TOKO` row via `createFlexibleCreditCycle` / `addFlexibleCreditAmount` + `buildInsertFlexibleCreditStmt` / `buildUpdateFlexibleCreditEngineStmt` inside `buildBatchStatements` with 0 `cash_flow` rows for credit, 0 `sync_versions` bumps, and 0 `audit_logs`; handled `changes === 0` optimistic lock conflict and `uq_flexible_credits_active` unique constraint collision cleanly (`409` + `rollbackDepositDebit()`); and returned `flexible_credit` snapshot + `credit_due_date` in the `201` response.
- `functions/api/pos/sales/[id].ts` — Added parallel lookup to `flexible_credits WHERE member_id = ? AND credit_type = 'BON_TOKO'` when `paidCredit > 0 && sale.member_id`, parsing `additions_json` via `parseFlexibleCreditAdditionsJson` to match `ref === sale.sale_number` (or `sale.id`) and attach `credit_due_date` onto both `receipt` and top-level response JSON with 0 legacy table or `audit_logs` queries.

## Verification
- `npx tsc -p functions/tsconfig.json --noEmit`: ✅ Passed (exit 0 after final edit)
- `npx tsc --noEmit`: ✅ Passed (exit 0 after final edit)
- `Select-String -Path 'functions/api/pos/checkout.ts','functions/api/pos/sales/[id].ts' -Pattern 'audit_logs|writeAuditLog|store_credit_|bumpSyncVersion' -Quiet`: ✅ Passed (`CLEAN_ZERO_MATCHES`)
- `npx vitest run src/services/retailReport.test.ts functions/api/pos/checkoutBelanja.test.ts functions/api/sync/productsMutationHooks.test.ts`: ✅ Passed (3 test files, 32 tests passed)
- `npx tsx ".../scratch/verify_118_4.ts"`: ✅ Passed (`ALL_118_4_RUNTIME_CHECKS_PASSED` — verified `400` missing `credit_due_date`, `201` initial `BON_TOKO` creation + snapshot + 0 `cash_flow`, `409 OVERDUE_ADMIN_APPROVAL_REQUIRED`, `403` wrong admin credentials, `201` valid PBKDF2 `admin_override_auth` preserving `active_session_id`, `GET /api/pos/sales/:id` returning historical `credit_due_date` from `additions_json`, `409` dirty-check race conflict, and 0 SQL touching `sync_versions`/`store_credit_*`/`audit_logs`).

## Deferred / Handoff Notes
- `functions/api/loans/engine1Loans.test.ts` (around lines 2152–2160) sends `paid_credit: 400_000` to `POST /api/pos/checkout` without `credit_due_date` and uses legacy `store_credit_*` mock assumptions; updating it is explicitly out of scope for 118-4 and is scheduled in `118-13-PLAN.md` Task 3.
- Full Engine 3 POS Bon Toko integration tests (`engine3FlexibleCredits.test.ts`) and live local D1 E2E verification (`wrangler pages dev` + `siskop-db --local`) are scheduled in Waves 6–7 (`118-13-PLAN.md` and `118-16-PLAN.md`).
