# Phase 118 Brief (User-Provided, Authoritative) — Cutover Mesin 3: Piutang Bergulir (`flexible_credits`)

> Source: user `/plan` request 2026-12-14. This brief is the locked requirement set for Phase 118.
> Precedence: PROJECT_RULES.md, GSD-STYLE.md, .gsd/ROADMAP.md, .gsd/THREE_ENGINE_ROADMAP.md,
> skills `.agents/skills/cloudflare-d1-version-sync` (if present) + `cloudflare-d1-bulk-import` + `cloudflare-d1-efficiency`.
> Pattern references: Phase 116 (`functions/lib/depositEngineD1.ts`) and Phase 117 (`functions/lib/loanEngineD1.ts`).

## Executive Summary
Move all read/write operations for the Revolving/Accumulating Credit family — **Bon Toko POS (`BON_TOKO`)**,
**Gagal Debet / Dana Talangan (`DANA_TALANGAN`)**, **Pinjaman Bayar Sendiri (`BAYAR_SENDIRI`)**, plus full
readiness of the **`SISA_KLIRING`** guard for Phase 119 — onto **Mesin 3 (`flexible_credits` +
`src/shared/engines/flexibleCreditEngine.ts`)** as Single Source of Truth. Stop routine writes to legacy
bon toko & gagal debet tables (keep them intact as read-only archive, NO `DROP TABLE`), and wire local
IndexedDB cache (`sync_versions: 'flexible_credits'`).

## Hard Rules
- **0 queries & 0 row writes to `audit_logs`** in every new/modified endpoint or service.
- **Local DB `--local` ONLY** — never run migrations or write commands against `--remote`.
- **D1 types:** Rupiah = `INTEGER` (`toIntRupiah`), boolean `0`/`1`, dates & JSON = `TEXT` (ISO-8601).
- **Terminology:** "Gagal Debet (Dana Talangan)" is valid ONLY for `credit_type = 'DANA_TALANGAN'` in Mesin 3.
  Batch cancellation in Mesin 1 & 2 must NOT use the term "Gagal Debet".
- No native `alert`/`confirm`/`prompt` in new/modified UI.

## Mesin 3 Business Rules (100% required)
1. **One active row per cycle per `(member_id, credit_type)`**
   - Guarded by partial unique index `uq_flexible_credits_active`.
   - A member may hold `BON_TOKO`, `DANA_TALANGAN`, `BAYAR_SENDIRI` active in parallel.
   - While the `ACTIVE` row has `remaining_balance > 0`, every new addition of same type accumulates onto it:
     `remaining_balance = prev_rem + amt`, `total_principal_accumulated += amt`, `addition_count += 1`,
     `last_addition_date = transaction_date`, `due_date = new_due_date`, appending to `additions_json`
     (`seq`, `dt`, `amt`, `prev_rem`, `new_rem`, `due`, `ref`, + override metadata if overdue).
   - When `remaining_balance === 0` → `status = 'PAID'`, `closed_at = transaction_date`, leaves active cache;
     next addition of same type opens a NEW cycle row with `addition_count = 1`, `installment_count = 0`
     (Angsuran ke-1 again).
2. **Manual `due_date` (`YYYY-MM-DD`) required on every addition** for all three types (POS checkout with
   `paid_credit > 0`, DANA_TALANGAN input/import, BAYAR_SENDIRI disbursement/addition).
   - Row `due_date` always updated to latest addition's promise; history preserved in `additions_json`.
   - `transaction_date` (bookkeeping date) strictly separate from `due_date` (promise date).
3. **Addition while overdue (`transaction_date > credit.due_date && remaining_balance > 0`)**
   - Allowed only with explicit Admin approval + new `due_date` + short `reason`.
   - Server hard-rejects (`403/409`, code `'OVERDUE_ADMIN_APPROVAL_REQUIRED'`) any overdue addition without
     verified Admin authorization.
   - Caller `role === 'admin'`: send `overdue_override: { approved: true, reason }`.
   - Non-admin operator/cashier (e.g. `/admin/kasir`): on-the-spot Admin authorization
     `admin_override_auth: { email/username, password, reason }` verified server-side against `users` with
     `role = 'admin'` (and active) using existing PBKDF2-SHA256 helper — WITHOUT replacing cashier session.
   - Record in `additions_json` entry: `overdue_override: { prev_due, new_due, approved_by, reason }`.
4. **Free installments "Angsuran ke-n" & cancellation**
   - No monthly billing; any amount (`amt > 0 && amt <= remaining_balance`) via
     `applyFlexibleCreditInstallment`, stored as Angsuran ke-1..ke-n in `installments_json` with
     `dt`, `amt`, `rem_after`, `m` (method), `ref`.
   - `cancelFlexibleCreditInstallment` for correction: restores `remaining_balance`, status back to `'ACTIVE'`
     if it was `'PAID'`, shifts `monthly_summary_json`/`yearly_summary_json`, removes/reduces paired `cash_flow`.
5. **`cash_flow` per `credit_type`**
   - `BON_TOKO`: addition from POS checkout writes **0** `cash_flow` rows (POS nota `POS...` stored as `ref`
     in `additions_json`; item detail stays in `sales`). Installment writes **1** `type='in'` row (except
     SHU compensation method).
   - `DANA_TALANGAN`: addition writes **1** `type='out'` row (or 1 consolidated row per import batch) when
     `recordCashFlow !== false` on `transaction_date`. Installment writes 1 `type='in'` row.
   - `BAYAR_SENDIRI`: new disbursement/addition (0% interest) writes **1** `type='out'` row for the NEW amount
     only (not accumulated total). Installment writes 1 `type='in'` row.
   - `SISA_KLIRING`: new debt additions forbidden (`400` from engine & endpoint); only installments
     (`type='in'`).
6. **`BAYAR_SENDIRI` vs Loans module** — "Bayar Sendiri" product/flow routes cleanly to Mesin 3
   (`flexible_credits`), no longer creating monthly-scheduled contracts in Mesin 1 (`loans`); scheduled
   loans (`REGULER`, `PEMBIAYAAN_BARANG`, etc.) stay 100% in Mesin 1.
7. **Local cache `'flexible_credits'` & POS anti-reload-storm**
   - Add `'flexible_credits'` to `SyncMasterTable` in `src/utils/masterSyncCache.ts`.
   - Ledgers (Bon Toko, Gagal Debet/Dana Talangan, Bayar Sendiri) read from `getSyncedFlexibleCredits()`
     (`GET /api/flexible-credits?scope=active`).
   - Member selection in POS (`/admin/kasir`) and payment counter (`/admin/setoran`) reads real-time single
     member (`GET /api/flexible-credits?member_id=...&realtime=1`, `Cache-Control: no-store`).
   - Routine POS checkout (`paid_credit > 0`) must NOT bump `sync_versions('flexible_credits')`; patch in-place
     on cashier client via `patchCachedMasterData('flexible_credits', ...)`. Admin mutations (DANA_TALANGAN
     input/import, BAYAR_SENDIRI addition, installment payment, installment cancellation) MUST bump
     `sync_versions('flexible_credits')` atomically inside `env.DB.batch()`.

## Target Files
1. Engine & backend helpers
   - `src/shared/engines/flexibleCreditEngine.ts` (Phase 115 engine; extend as needed keeping all tests green)
   - `functions/lib/flexibleCreditEngineD1.ts` (NEW, uniform with `depositEngineD1.ts` & `loanEngineD1.ts`:
     dirty-check `buildInsertFlexibleCreditStmt` / `buildUpdateFlexibleCreditEngineStmt`,
     `verifyOverdueAdminOverride`, unit/consolidated `cash_flow` helper, `buildBumpFlexibleCreditsSyncStmt`)
2. Backend API
   - `functions/api/flexible-credits/index.ts` — `GET ?scope=active`, `?member_id=...&realtime=1`,
     `?credit_type=...`, `?status=ACTIVE|PAID|ALL`; `POST` add/accumulate (reject `SISA_KLIRING` 400,
     require manual `due_date`, overdue admin override, cash_flow per type + 1 bump in one batch).
   - `functions/api/flexible-credits/[id].ts` — `GET` full cycle detail with parsed `additions`,
     `installments`, `monthly_summary`, `yearly_summary`.
   - `functions/api/flexible-credits/installments.ts` — `POST` Angsuran ke-n (single & batch/import), auto
     `PAID` + `closed_at`, `cash_flow` in (except `recordCashFlow === false` / `KOMPENSASI_SHU`), bump;
     `POST action='cancel_installment'` / `DELETE` cancellation.
   - `functions/api/pos/checkout.ts` — `paid_credit > 0` accumulates to `BON_TOKO` with required
     `credit_due_date`, overdue guard (409 with `remaining_balance` & `due_date` details), 0 legacy writes,
     0 cash_flow for credit portion, NO bump; return fresh `flexible_credit` snapshot in response.
   - Compatibility adapters: `functions/api/store-credit/*`, `functions/api/failed-debits/*`,
     `functions/api/audit-orphan/*`, `functions/lib/dashboardMetrics.ts` read/write `flexible_credits`
     (0 routine writes to legacy tables; `member-financials` reads ACTIVE flexible credits;
     orphan scan 0 false positives).
3. Frontend
   - `src/utils/masterSyncCache.ts` (add `'flexible_credits'`)
   - `src/services/flexibleCreditService.ts` (NEW: `getSyncedFlexibleCredits`,
     `getRealtimeMemberFlexibleCredits`, `addFlexibleCredit`, `payFlexibleCreditInstallment`,
     `cancelFlexibleCreditInstallment`, `patchFlexibleCreditCacheAfterPosCheckout`)
   - Cutover: `storeCreditLedgerService.ts`, `posCreditService.ts`, `posCheckoutService.ts`,
     `failedDebitService.ts`, `setoranService.ts` (Bon Toko / Gagal Debet / Bayar Sendiri parts),
     `salaryImportService.ts` (Bon Toko & Gagal Debet repayment parts); invalidate `'flexible_credits'` on
     non-POS mutations.
   - UI:
     - POS `/admin/kasir` (`src/pages/pos/`): required "Batas Waktu Pelunasan (due_date)" input when
       `paid_credit > 0` (no silent default), show current active Bon Toko balance + last due date (real-time),
       red overdue banner, Admin Overdue Override modal (admin: reason + new due date; operator: admin
       email/username + password + reason verified on server without logging cashier out).
     - Ledgers Bon Toko & Gagal Debet (`/admin/gagal-debet`, Bon Toko page/tab, `/admin/setoran`): list from
       cache filtered per type; columns Akumulasi Utang, Total Terbayar, Sisa Utang, Progres Angsuran
       (ke-n), Batas Waktu with yellow (≤ 7 days) / red (overdue) highlight; DANA_TALANGAN add form with
       manual due_date, accumulation preview (Sisa Lama + Tambahan Baru = Total Baru), override form when
       overdue; detail & payment modal with additions history, installments ke-1..ke-n, free amount input,
       "Lunasi Penuh", "Batalkan Angsuran" with React confirm modal.
     - Pinjaman Bayar Sendiri: integrate creation/addition & repayment (check `/admin/pengajuan-pinjaman`
       when product code/type is `BAYAR_SENDIRI` and/or dedicated tab in loans module): show running balance,
       accumulation simulation, manual due_date, overdue override, Angsuran ke-n payment modal.

## Verification Requirements
- `npx tsc -p functions/tsconfig.json --noEmit`, `npx tsc --noEmit`, `npx vitest run`, `npm run build`,
  `.\scripts\validate-all.ps1`, `node scripts/backfill-three-engines.mjs` (Rp 0 diff) — all exit 0.
- Static scans: 0 routine writes to legacy tables (`store_credit_*`, `failed_debits*`) and `audit_logs` in
  modified endpoints; 0 native `alert`/`confirm`/`prompt` in modified UI.
- Vitest: backend `functions/api/flexible-credits/engine3FlexibleCredits.test.ts` + POS checkout Bon Toko /
  overdue override tests; update frontend service tests to Mesin 3 contract.
- Live local E2E (`wrangler pages dev dist --local --port 8788` + `siskop-db --local`), documented in
  `.gsd/phases/118/E2E-REPORT.md`, synthetic data cleaned back to baseline:
  1. BAYAR_SENDIRI accumulation + Angsuran ke-n + new cycle: add 2,000,000 → 1 ACTIVE row & 1 cash out
     2,000,000 → pay ke-1 500,000 → rem 1,500,000 & cash in 500,000 → add 1,000,000 (new due) → still 1 row,
     rem 2,500,000, addition_count 2, cash out only 1,000,000 → pay ke-2 2,500,000 → PAID, absent from
     `?scope=active` → new addition opens new row (addition_count 1, installment_count 0).
  2. POS BON_TOKO: checkout paid_credit 150,000 with past credit_due_date 2026-01-10 → ACTIVE BON_TOKO,
     0 cash out, sync_versions('flexible_credits') unchanged; checkout 50,000 again without admin auth →
     rejected 403/409 OVERDUE_ADMIN_APPROVAL_REQUIRED; retry with on-the-spot admin auth + new due + reason
     → 200, rem 200,000, due updated, additions_json has overdue_override (prev_due, new_due, approved_by,
     reason).
  3. DANA_TALANGAN + cancellation: add 500,000 → cash out 500,000 → pay ke-1 500,000 (PAID, cash in) →
     cancel_installment → ACTIVE, rem 500,000, paired cash-in removed.
  4. SISA_KLIRING guard: POST add with SISA_KLIRING → 400.
  5. D1 hygiene: 0 new rows in `audit_logs` and legacy bon/gagal-debet tables; `/api/audit-orphan/scan`
     0 false positives.
  6. Reconciliation: `node scripts/backfill-three-engines.mjs` exit 0, diff Rp 0.
- Finish: mark Phase 118 complete in `.gsd/STATE.md` / `.gsd/ROADMAP.md`, ready for Phase 119; atomic Git
  commits per wave (no empty commits, no shell chaining).
