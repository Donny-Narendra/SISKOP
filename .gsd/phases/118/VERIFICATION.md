---
phase: 118
verified: 2026-12-14T04:53:00Z
status: passed
verdict: PASS
score: 6/6 must-haves verified
pass_count: 6
total_count: 6
is_re_verification: false
---

# Phase 118 Verification Report — Cutover Mesin 3: Piutang Bergulir (`flexible_credits`)

## Summary

**6/6** must-haves verified independently against the codebase (`src/`, `functions/`, `migrations/`, `scripts/`), test suites, static hygiene scans, and `.gsd/phases/118/E2E-REPORT.md`.

**Verdict:** `PASS`

> **Environment Note (Git Worktree):** Independent verification ran inside the isolated verifier git worktree (`subagent-Phase-118-Independent-Verifier-gsd-verifier-68db94b0`). The worktree's `node_modules` initially omitted 71 lockfile packages (including `@cloudflare/workers-types` and `wrangler`), causing the first `npx tsc -p functions/tsconfig.json --noEmit` run to fail with `error TS2688`. Restoring those exact lockfile packages strictly offline from the local npm cache (`npm install --no-save --offline --ignore-scripts --no-audit --no-fund`, zero tracked files altered) enabled full empirical verification of `npx tsc -p functions/tsconfig.json --noEmit` (exit `0`). Because `.wrangler/` local D1 state is gitignored and resides only in the primary workspace, live local D1 E2E execution and `backfill-three-engines.mjs` were verified via `.gsd/phases/118/E2E-REPORT.md`, `scripts/backfill-three-engines.mjs`, and `functions/api/flexible-credits/engine3FlexibleCredits.test.ts`.

---

## Must-Haves

### ✅ 1. All 7 Mesin 3 Business Rules (Pure Engine, D1 Helpers, Endpoints, & Backend Tests)
**Status:** PASS  
**Method:** Direct inspection of `migrations/0017_three_engine_schema_expand.sql`, `src/shared/engines/flexibleCreditEngine.ts`, `functions/lib/flexibleCreditEngineD1.ts`, `functions/api/flexible-credits/*`, `functions/api/pos/checkout.ts`, `functions/api/loans/index.ts`, and `functions/api/flexible-credits/engine3FlexibleCredits.test.ts` + live Vitest run.  
**Evidence:**
1. **One active row per cycle per `(member_id, credit_type)`:** Partial unique index `uq_flexible_credits_active ON flexible_credits (member_id, credit_type) WHERE status = 'ACTIVE'` in `migrations/0017_three_engine_schema_expand.sql`; `findActiveFlexibleCredit` + accumulation (`addFlexibleCreditAmount`) + `409 ACTIVE_FLEXIBLE_CREDIT_CYCLE_CONFLICT` guard; `remaining_balance === 0` sets `status = 'PAID'` & `closed_at` in `rebuildFlexibleCreditSummaries` / `applyFlexibleCreditInstallment`; next addition creates new cycle (`addition_count = 1`, `installment_count = 0`).
2. **Manual `due_date` (`YYYY-MM-DD`) required on every addition:** Enforced with `400 DUE_DATE_REQUIRED` in `functions/api/flexible-credits/index.ts` (`POST`), `functions/api/pos/checkout.ts` (`credit_due_date` for `paidCredit > 0`), and `functions/api/failed-debits/index.ts` (`POST` & `batch_import`); `transaction_date` kept strictly separate from `due_date`; cycle `due_date` updated to latest addition.
3. **Overdue addition Admin override without replacing cashier session:** `isFlexibleCreditOverdue` (`txDate > dueDate && status === 'ACTIVE' && remaining_balance > 0`) triggers `verifyOverdueAdminOverride` in `functions/lib/flexibleCreditEngineD1.ts`: returns `409 OVERDUE_ADMIN_APPROVAL_REQUIRED` when missing approval, accepts `overdue_override: { approved: true, reason }` for admin callers, verifies `admin_override_auth: { email, password, reason }` against `users` (`LOWER(email)`, `role = 'admin'`, `is_active = 1`) via PBKDF2-SHA256 `verifyPassword` (`functions/lib/auth.ts`) with `403 INVALID_ADMIN_OVERRIDE_CREDENTIALS` on invalid/inactive credentials and without mutating `active_session_id` or cookies, and persists `overdue_override`, `prev_due`, `new_due`, `approved_by`, `reason` in `additions_json`.
4. **Free installments "Angsuran ke-n" & cancellation with `409` active-cycle guard:** `applyFlexibleCreditInstallment` and `cancelFlexibleCreditInstallmentByRefOrNumber` handle single and batch payments (`functions/api/flexible-credits/installments.ts`, `[id]/installments.ts`). Cancellation restores `status = 'ACTIVE'`, clears `closed_at`, shifts `monthly_summary_json`/`yearly_summary_json`, reverses/decrements paired `cash_flow` (`prepareReverseFlexibleCreditInstallmentCashFlowStmt`), and rejects `409 ACTIVE_FLEXIBLE_CREDIT_CYCLE_CONFLICT` if reopening a `PAID` cycle while a newer `ACTIVE` cycle exists for `(member_id, credit_type)`.
5. **`cash_flow` per `credit_type`:**
   - `BON_TOKO`: POS checkout writes `0` `cash_flow` rows for `paid_credit`; installment writes `1` `in` row (`Pelunasan Bon Toko`) except SHU compensation (`KOMPENSASI_SHU`, `kompensasi_shu_rat`, `KOMPENSASI_POTONG_SHU`) or `recordCashFlow === false`.
   - `DANA_TALANGAN`: addition writes `1` `out` row (`TALANGAN_GAGAL_DEBET`) or 1 consolidated row per import batch when `recordCashFlow !== false`; installment writes `1` `in` row (`PELUNASAN_GAGAL_DEBET`).
   - `BAYAR_SENDIRI`: disbursement/addition writes `1` `out` row (`PENCAIRAN_BAYAR_SENDIRI`) strictly for the NEW addition `amount`; installment writes `1` `in` row (`ANGSURAN_BAYAR_SENDIRI`).
   - `SISA_KLIRING`: additions hard-rejected (`400 SISA_KLIRING_ADDITION_FORBIDDEN` in `POST /api/flexible-credits` & error in `addFlexibleCreditAmount`); installments write `1` `in` row (`PELUNASAN_SISA_KLIRING`).
6. **`BAYAR_SENDIRI` routed to Mesin 3; `BSSIPA` untouched in Mesin 1:** `functions/api/loans/index.ts` (`POST`) rejects `BAYAR_SENDIRI` (`loan_type`, `loan_type_code`, `loan_type_id`, or resolved `loanType.code`) with `400 USE_FLEXIBLE_CREDITS_ENGINE` pointing to `/api/flexible-credits`; `src/services/loanService.ts` blocks `BAYAR_SENDIRI` and provides `formatLoanTypeDisplayName` mapping `BSSIPA` -> `"Bayar Sendiri (Berjadwal/Markup)"` while leaving Mesin 1 schedules intact.
7. **Local cache `'flexible_credits'` & POS anti-reload-storm:** `src/utils/masterSyncCache.ts` registers `'flexible_credits'` (`ACTIVE_FLEXIBLE_CREDITS_SYNC_ENDPOINT = '/api/flexible-credits?scope=active'`); `GET /api/flexible-credits?member_id=...&realtime=1` sets `Cache-Control: no-store`; `POST /api/pos/checkout` does NOT call `buildBumpFlexibleCreditsSyncStmt` and returns `flexible_credit` snapshot patched in-place by `patchFlexibleCreditCacheAfterPosCheckout` (`patchCachedMasterData('flexible_credits', ...)`); admin mutations (`flexible-credits/*`, `store-credit/payments.ts`, `failed-debits/*`, `year-end/index.ts`) include `buildBumpFlexibleCreditsSyncStmt(db)` atomically in batch.

---

### ✅ 2. Compatibility Adapters, Secondary Backend Consumers, & Reconciliation Script
**Status:** PASS  
**Method:** Direct inspection of `functions/api/store-credit/*`, `functions/api/failed-debits/*`, `functions/api/registers/next.ts`, `functions/api/audit-orphan/scan.ts`, `functions/api/cash-flow/[id].ts`, `functions/api/cash-flow/audit.ts`, `functions/api/reports/financial.ts`, `functions/lib/fiscalMonthlySummary.ts`, `functions/api/monthly-closing/preview.ts`, `functions/api/dashboard.ts`, `functions/api/year-end/index.ts`, `functions/api/pos/settings.ts`, `functions/api/system/reset.ts`, and `scripts/backfill-three-engines.mjs`.  
**Evidence:**
- `/api/store-credit/*` and `/api/failed-debits/*` operate directly on `flexible_credits` (`BON_TOKO` and `DANA_TALANGAN`), enforcing manual `due_date`, overdue Admin override (`verifyOverdueAdminOverride`), consolidated batch `cash_flow`, and `cancel_installment` delegation with `409` active-cycle guard.
- `/api/registers/next.ts` scans `flexible_credits.additions_json` / `installments_json` without touching legacy write paths.
- `/api/cash-flow/[id].ts`, `/api/cash-flow/audit.ts`, and `/api/audit-orphan/scan.ts` register all Mesin 3 `cash_flow` categories and validate `flexible_credits` IDs + `additions_json[].ref` + `installments_json[].ref` (0 false positives verified in `engine3FlexibleCredits.test.ts`).
- `reports/financial.ts`, `fiscalMonthlySummary.ts`, `monthly-closing/preview.ts`, and `dashboard.ts` aggregate all 4 `credit_type` values from `flexible_credits` (including `BAYAR_SENDIRI` and `SISA_KLIRING` in `totalLoanReceivable` / `totalCurrentAssets`), with safe pre-cutover fallback.
- `year-end/index.ts` executes SHU bon compensation via `applyFlexibleCreditInstallment(..., { method: 'kompensasi_shu_rat' })` + `buildUpdateFlexibleCreditEngineStmt` + `buildBumpFlexibleCreditsSyncStmt`, with zero `store_credit_*` writes.
- `scripts/backfill-three-engines.mjs` skips post-cutover rows, validates internal `flexible_credits` consistency (`SUM(additions) == total_principal_accumulated`, `SUM(installments) == total_paid`, `principal - paid == remaining_balance`, array lengths == counts) across all 4 `credit_type`s, and scopes legacy parity checks strictly to pre-cutover `fc-bon-*` / `fc-fd-*` rows (`--local` only, rejecting `--remote`).

---

### ✅ 3. Frontend Services & UI Cutover (POS, Bon Toko, Gagal Debet, Setoran, Pengajuan Pinjaman, Referensi Kas)
**Status:** PASS  
**Method:** Code inspection of `src/utils/masterSyncCache.ts`, `src/services/flexibleCreditService.ts`, `posCreditService.ts`, `posCheckoutService.ts`, `storeCreditLedgerService.ts`, `failedDebitService.ts`, `loanService.ts`, `setoranService.ts`, `salaryImportService.ts`, `cashFlowAuditService.ts`, and UI components/pages, backed by Vitest service & component test suites.  
**Evidence:**
- `SplitPaymentModal.tsx` & `src/pages/pos/index.tsx`: legacy tenor selector removed; manual `creditDueDate` required when `paidCredit > 0` (no silent default); `MemberCreditBadge.tsx` displays `Bon Toko Berjalan` + `Batas Waktu` + overdue/due-soon pill; React Admin Overdue Override panel sends `overdueOverride` (admin) or `adminOverrideAuth` (`email`, `password`, `reason` for operator without changing cashier session) and handles `409 OVERDUE_ADMIN_APPROVAL_REQUIRED` / `403`.
- `BukuBesarBonToko.tsx`, `BayarBonModal.tsx`, `StoreCreditScheduleModal.tsx`, `GagalDebet.tsx`, `FailedDebitDetailModal.tsx`, `FailedDebitExportImportModal.tsx`: show `Akumulasi Utang`, `Total Terbayar`, `Sisa Utang`, `Angsuran ke-n`, and `Batas Waktu` (yellow `<= 7` days / red overdue); support free-amount + `Lunasi Penuh` + `Batalkan Angsuran` via React `showConfirm`; `GagalDebet` & `FailedDebitExportImportModal` enforce manual `due_date`, accumulation preview, and overdue Admin override.
- `SetoranPage.tsx` & `setoranService.ts`: fetches `getRealtimeMemberFlexibleCredits(member.id)`, displays `BON_TOKO`, `DANA_TALANGAN` (`Gagal Debet (Dana Talangan)`), `BAYAR_SENDIRI`, `SISA_KLIRING` as `category: 'flexible_credit'` with `Angsuran ke-(n+1)` and due badges, pays via `payFlexibleCreditInstallment`, and exposes `cancelSetoranFlexibleCreditInstallment`.
- `PengajuanPinjaman.tsx`: labels `BSSIPA` via `formatLoanTypeDisplayName` as `"Bayar Sendiri (Berjadwal/Markup)"` (Mesin 1), routes `"Pinjaman Bayar Sendiri (Piutang Bergulir)"` (`BAYAR_SENDIRI`) exclusively to Mesin 3 (`getRealtimeMemberFlexibleCredits`, `addFlexibleCredit`, `payFlexibleCreditInstallment`, `cancelFlexibleCreditInstallment`) with manual `due_date`, accumulation simulation, overdue Admin override, and `Angsuran ke-n` management modal.
- `CashFlowReferenceModal.tsx`: resolves all Mesin 3 `cash_flow` categories and displays `due_date` metadata.

---

### ✅ 4. Hygiene & Terminology Invariants
**Status:** PASS  
**Method:** Workspace-wide `Select-String` static scans across `functions/`, `src/`, and `migrations/`.  
**Evidence:**
- **`audit_logs` scan:** `0` reads or writes to `audit_logs` in all new/modified Mesin 3 endpoints & helpers (`functions/api/cash-flow/audit.ts` `case 'audit_logs'` explicitly returns `[]`).
- **Legacy Bon / Gagal Debet routine writes scan:** `0` routine `INSERT`/`UPDATE`/`DELETE` statements to `store_credit_*` or `failed_debits*` outside explicit admin reset handlers (`pos/settings.ts` `reset_history` and `system/reset.ts`) and untouched legacy `cash-flow/index.ts`.
- **`DROP TABLE` scan:** `0` `DROP TABLE` statements across `migrations/*.sql`, `functions/**/*.ts`, and `scripts/*.mjs` (only comment `-- DILARANG DROP TABLE` in `0017_three_engine_schema_expand.sql`).
- **Native UI dialogs scan:** `0` matches for `\b(alert|confirm|prompt)\s*\(` across all Phase 118 modified UI components & pages (`SplitPaymentModal.tsx`, `pos/index.tsx`, `MemberCreditBadge.tsx`, `BukuBesarBonToko.tsx`, `BayarBonModal.tsx`, `StoreCreditScheduleModal.tsx`, `GagalDebet.tsx`, `FailedDebitDetailModal.tsx`, `FailedDebitExportImportModal.tsx`, `SetoranPage.tsx`, `PengajuanPinjaman.tsx`, `CashFlowReferenceModal.tsx`).
- **Terminology scan:** `0` occurrences of `"Gagal Debet"` in `BukuBesarBonToko.tsx`, `BayarBonModal.tsx`, `StoreCreditScheduleModal.tsx`, `SplitPaymentModal.tsx`, `pos/index.tsx`, `functions/api/loans/*.ts`, or `functions/api/deposits/*.ts`; `"Gagal Debet (Dana Talangan)"` is strictly scoped to `DANA_TALANGAN`.
- **Anti-pattern / skipped-test scan:** `0` `TODO`/`FIXME`/`XXX`/`HACK`/stub implementations in core Engine 3 files; `0` `.skip`/`.todo`/`.only` tests across the entire Vitest suite.

---

### ✅ 5. Empirical Typechecks, Vitest Suite, Build, & Repo Validators
**Status:** PASS  
**Method:** Executed commands directly in the verifier worktree after restoring the 71 missing lockfile packages offline.  
**Evidence:**
```
> npx tsc --noEmit
Command exited with code 0. (0 errors)

> npx tsc -p functions/tsconfig.json --noEmit
Command exited with code 0. (0 errors)

> npx vitest run
Test Files  162 passed (162)
     Tests  2279 passed (2279)
Duration  10.67s

> npx vite build --outDir "C:\Users\Admin\.gemini\antigravity\brain\93f2cd3e-acae-4230-ba62-ddba2476da1d\scratch\dist-verify"
vite v8.3.1 building client environment for production...
✓ 2318 modules transformed.
✓ built in 1.51s (exit 0)

> .\scripts\validate-all.ps1
Skills checked: 41, Errors: 0
Subagents checked: 5, Errors: 0
Templates checked: 24, Errors: 0
Scripts checked: 8, Errors: 0
✅ All validators passed! (exit 0)
```

---

### ✅ 6. Live Local D1 E2E Report & Baseline Cleanup Verification
**Status:** PASS  
**Method:** Verified `.gsd/phases/118/E2E-REPORT.md` against all 6 required scenarios in `.gsd/phases/118/PHASE-BRIEF.md` and `.gsd/phases/118/118-16-PLAN.md`, plus `.gsd/STATE.md`, `.gsd/ROADMAP.md`, and `.gsd/THREE_ENGINE_ROADMAP.md`.  
**Evidence:** `.gsd/phases/118/E2E-REPORT.md` (`status: PASS (6/6 Scenarios)`, `target_db: siskop-db --local (NEVER --remote)`, `server: npx wrangler pages dev dist --local --port 8788`) records complete HTTP + SQL evidence for:
1. **Scenario 1 (`BAYAR_SENDIRI`):** `POST /api/loans` returns `400 USE_FLEXIBLE_CREDITS_ENGINE`; initial `2,000,000` (`201`, 1 `out` `PENCAIRAN_BAYAR_SENDIRI`); `ke-1` `500,000` (`200`, rem `1,500,000`, 1 `in`); addition `1,000,000` (`200`, same 1 `ACTIVE` row, rem `2,500,000`, `addition_count=2`, `cash_flow out` only `1,000,000`); `ke-2` `2,500,000` (`PAID`, absent from `?scope=active`); subsequent addition opens new cycle (`addition_count=1`, `installment_count=0`).
2. **Scenario 2 (POS `BON_TOKO` + Overdue Override):** Checkout `150,000` (`credit_due_date: 2026-01-10`) -> `201`, `0` `cash_flow` delta (`8 -> 8`), `sync_versions('flexible_credits')` unchanged (`6 -> 6`); operator checkout `50,000` without auth -> `409 OVERDUE_ADMIN_APPROVAL_REQUIRED`; wrong admin password -> `403 INVALID_ADMIN_OVERRIDE_CREDENTIALS`; valid on-the-spot admin auth -> `201`, rem `200,000`, `additions[1]` records `overdue_override`, `prev_due`, `new_due`, `approved_by`, `reason`, `sync_versions` still `6`, operator `active_session_id` & `GET /api/auth/me` intact.
3. **Scenario 3 (`DANA_TALANGAN` + `cancel_installment` + `409` guard):** Add `500,000` (`out` `TALANGAN_GAGAL_DEBET`); pay `500,000` (`PAID`, `in` `PELUNASAN_GAGAL_DEBET`); `cancel_installment` restores `ACTIVE` (`500,000`, `cashFlowReversalAction = 'deleted'`); after re-paying to `PAID` and opening a new `ACTIVE` cycle, `cancel_installment` on old `PAID` cycle returns `409 ACTIVE_FLEXIBLE_CREDIT_CYCLE_CONFLICT`.
4. **Scenario 4 (`SISA_KLIRING` guard):** `POST /api/flexible-credits` with `credit_type: 'SISA_KLIRING'` returns `400 SISA_KLIRING_ADDITION_FORBIDDEN`.
5. **Scenario 5 (D1 Hygiene & Orphan Audit):** `GET /api/audit-orphan/scan` returns `summary.totalCount = 0` (0 false positives); `audit_logs`, `store_credit_*`, `failed_debits*` deltas all `0`.
6. **Scenario 6 (Reconciliation & Baseline Cleanup):** `node scripts/backfill-three-engines.mjs` exited `0` with **Rp 0** diff both before and after cleanup; dev daemon stopped and local D1 restored exactly to baseline (`matchesBaselineCounts: true`, `matchesBaselineSync: true`, `matchesBaselineDashboard: true`, `fiscal_monthly_summaries` `SUM(needs_recalc) = 0`).

---

## Artifacts & Key Links Matrix (3-Level Check)

| Artifact | Exists | Substantive | Wired |
| --- | --- | --- | --- |
| `src/shared/engines/flexibleCreditEngine.ts` | ✓ | ✓ | ✓ (`flexibleCreditEngineD1.ts`, `flexibleCreditService.ts`, `checkout.ts`, `audit-orphan/scan.ts`) |
| `functions/lib/flexibleCreditEngineD1.ts` | ✓ | ✓ | ✓ (`/api/flexible-credits/*`, `pos/checkout.ts`, `store-credit/*`, `failed-debits/*`, `year-end`) |
| `functions/api/flexible-credits/*` | ✓ | ✓ | ✓ (`flexibleCreditService.ts`, `engine3FlexibleCredits.test.ts`) |
| `functions/api/pos/checkout.ts` & `sales/[id].ts` | ✓ | ✓ | ✓ (`posCheckoutService.ts`, `SplitPaymentModal.tsx`, `POSPage`) |
| `functions/api/loans/index.ts` | ✓ | ✓ | ✓ (`loanService.ts`, `PengajuanPinjaman.tsx`, `engine1Loans.test.ts`) |
| `functions/api/store-credit/*` & `failed-debits/*` | ✓ | ✓ | ✓ (`storeCreditLedgerService.ts`, `failedDebitService.ts`) |
| `functions/api/audit-orphan/scan.ts` & `cash-flow/*` | ✓ | ✓ | ✓ (`orphanAuditService.ts`, `cashFlowAuditService.ts`) |
| `functions/api/reports/financial.ts`, `dashboard.ts`, `year-end/index.ts`, `monthly-closing/preview.ts`, `fiscalMonthlySummary.ts` | ✓ | ✓ | ✓ (`financial.test.ts`, `fiscalMonthlySummary.test.ts`) |
| `src/utils/masterSyncCache.ts` & `src/services/flexibleCreditService.ts` | ✓ | ✓ | ✓ (`masterSyncCache.test.ts`, POS, Bon Toko, Gagal Debet, Setoran, Payroll, Pengajuan) |
| UI pages/modals (`POS`, `BukuBesarBonToko`, `GagalDebet`, `SetoranPage`, `PengajuanPinjaman`, `CashFlowReferenceModal`) | ✓ | ✓ | ✓ (Vitest UI test suites passing) |
| `scripts/backfill-three-engines.mjs` & `.gsd/phases/118/E2E-REPORT.md` | ✓ | ✓ | ✓ (`E2E-REPORT.md` Rp 0 output & baseline verified) |

---

## Verdict

All 6 verification groups pass with empirical evidence. Phase 118 (Cutover Mesin 3 — Piutang Bergulir `flexible_credits`) meets every business rule, caching contract, hygiene invariant, and verification gate in `.gsd/phases/118/PHASE-BRIEF.md` and `118-1`–`118-16-PLAN.md`.
