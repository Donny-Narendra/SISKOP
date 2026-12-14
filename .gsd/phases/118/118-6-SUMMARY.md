---
phase: 118
plan: 6
completed_at: 2026-12-14T09:05:00+07:00
---

# Summary: Plan 118.6 — Penolakan `BAYAR_SENDIRI` di Mesin 1 + Registrasi Kategori `cash_flow` & Orphan Scanner Mesin 3

## Results
- 3/3 tasks completed and committed atomically.
- Enforced `400 Bad Request` (`code: 'USE_FLEXIBLE_CREDITS_ENGINE'`, `redirect_endpoint: '/api/flexible-credits'`) for `BAYAR_SENDIRI` in `POST /api/loans`, removed the Phase 117 Mesin 1 carve-out, and kept `BSSIPA` untouched as a Mesin 1 product.
- Registered all 8 Mesin 3 `cash_flow` categories (`PELUNASAN_BON_TOKO` / `'Pelunasan Bon Toko'`, `TALANGAN_GAGAL_DEBET`, `PELUNASAN_GAGAL_DEBET`, `PENCAIRAN_BAYAR_SENDIRI`, `ANGSURAN_BAYAR_SENDIRI`, `FLEXIBLE_CREDIT_DISBURSEMENT`, `FLEXIBLE_CREDIT_REPAYMENT`, `PELUNASAN_SISA_KLIRING`) in `functions/api/cash-flow/[id].ts` and `functions/api/cash-flow/audit.ts`, added `flexible_credits` audit dataset & `sync_failed_debits` reconciliation awareness, and eliminated all `writeAuditLog` / SQL `audit_logs` reads & writes across all 4 modified files.
- Updated `functions/api/audit-orphan/scan.ts` to query `flexible_credits` (plus archive `failed_debits` / `failed_debit_transactions` read-only IDs), validate `id`, `additions_json[].ref`, and `installments_json[].ref` with 0 false positives when legacy tables are empty, and flag orphan `flexible_credits` rows missing a valid `anggota`.

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Tolak `BAYAR_SENDIRI` dengan `400` di `functions/api/loans/index.ts` & hapus special-case Mesin 1 | `ddfcd9a5` | ✅ |
| 2 | Harmonisasi kategori Mesin 3 di `functions/api/cash-flow/[id].ts` & `functions/api/cash-flow/audit.ts` | `4ced05c3` | ✅ |
| 3 | Perbarui `functions/api/audit-orphan/scan.ts` untuk `flexible_credits` (0 False Positives) | `f7476f7b` | ✅ |

## Deviations Applied
- [Rule 1 - Bug/TypeScript] Explicitly typed `.flatMap((pair): Array<string | null> => [pair.in, pair.out])` in `functions/api/cash-flow/[id].ts` and `functions/api/cash-flow/audit.ts` to resolve `TS2677` / `TS18047` on `FLEXIBLE_CREDIT_CASH_FLOW_CATEGORIES` (`as const`).
- [Rule 1 - Cleanliness] Adjusted inline comments in `functions/api/cash-flow/audit.ts` (`case 'audit_logs': return [];`) so static `Select-String` compliance scans report 0 matches for `writeAuditLog|FROM audit_logs|INSERT INTO audit_logs`.

## Files Changed
- `functions/api/loans/index.ts` — Added pre-lookup and post-lookup `400 USE_FLEXIBLE_CREDITS_ENGINE` guard rejecting `BAYAR_SENDIRI` (`body.loan_type`, `body.loan_type_code`, `body.loan_type_id`, and resolved `loanType.code`), removed the Phase 117 `requestedLoanTypeCode !== 'BAYAR_SENDIRI'` special-case, and kept `BSSIPA` untouched.
- `functions/api/cash-flow/[id].ts` — Removed `writeAuditLog` import and calls on `PUT`/`PATCH`/`DELETE`, added all 8 Mesin 3 categories aligned with `FLEXIBLE_CREDIT_CASH_FLOW_CATEGORIES` / `isFlexibleCreditCashFlowCategory` to `SYSTEM_LINKED_CATEGORIES` and `isSystemLinkedCategory`.
- `functions/api/cash-flow/audit.ts` — Removed `writeAuditLog` import and all 5 `writeAuditLog` calls, added `flexible_credits` to `AuditDatasetTable` / `ALL_AUDIT_TABLES` / `TRACE_BACK_DEFAULT_TABLES` / `queryAuditTable` (with parsed `additions` & `installments`), updated `case 'audit_logs':` to return `[]` without querying DB, and updated `handleSyncFailedDebits` to read `flexible_credits` (`BON_TOKO`, `DANA_TALANGAN`, `BAYAR_SENDIRI`, `SISA_KLIRING`) so Mesin 3 `cash_flow` rows are recognized as valid and not overwritten or double-synced against archived `failed_debits`.
- `functions/api/audit-orphan/scan.ts` — Added `flexible_credits` (and read-only archive `failed_debits` / `failed_debit_transactions` IDs) to `onRequestGet` `Promise.all`; moved `TALANGAN_GAGAL_DEBET` & `PELUNASAN_GAGAL_DEBET` out of `EXEMPT_CASH_FLOW_CATEGORIES` into active validation across `validFlexibleCreditIds`, `validFlexibleAdditionRefs`, `validFlexibleInstallmentRefs`, and archive `validFailedDebitIds`; validated `PELUNASAN_BON_TOKO`, `PENCAIRAN_BAYAR_SENDIRI`, `ANGSURAN_BAYAR_SENDIRI`, `FLEXIBLE_CREDIT_DISBURSEMENT`, `FLEXIBLE_CREDIT_REPAYMENT`, and `PELUNASAN_SISA_KLIRING` against `flexible_credits`; added orphan `flexible_credits` detection when `member_id` is absent from `anggota`.

## Verification
- `npx tsc -p functions/tsconfig.json --noEmit`: ✅ Passed (exit 0 after final edit)
- `npx tsc --noEmit`: ✅ Passed (exit 0 after final edit)
- `Select-String -Path 'functions/api/loans/index.ts','functions/api/cash-flow/[id].ts','functions/api/audit-orphan/scan.ts' -Pattern 'audit_logs|writeAuditLog' -Quiet`: ✅ Passed (0 matches)
- `Select-String -Path 'functions/api/cash-flow/[id].ts','functions/api/cash-flow/audit.ts' -Pattern 'writeAuditLog|FROM audit_logs|INSERT INTO audit_logs' -Quiet`: ✅ Passed (0 matches)
- `npx vitest run functions/api/loans/products.test.ts src/services/cashFlowAuditService.test.ts src/pages/admin/AuditDataOrphan.test.tsx`: ✅ Passed (3 files, 61 tests passed)
- `npx vitest run functions/api/loans/engine1Loans.test.ts`: 4/6 passed (including `auditOrphanScanGet` 0 false-positives check); 2/6 failed at pre-tracked Phase 117 expectations (`line 1446` `BAYAR_SENDIRI -> 201` now returning `400`, and `line 2160` POS `paid_credit` missing `credit_due_date`).
- Bundled handler contract check (`esbuild` + `node verify-118-6.mjs` in scratch): ✅ Passed (`ALL 118-6 EMPIRICAL CHECKS PASSED!` — verified `POST /api/loans` `400 USE_FLEXIBLE_CREDITS_ENGINE` across `loan_type_code`/`loan_type`/`loan_type_id`/`lt-bs-legacy`, `BSSIPA -> 201`, `cash-flow/[id]` `409` protection on all Mesin 3 categories, `cash-flow/audit` `flexible_credits` read + `audit_logs: []` + `sync_failed_debits` `{ syncedCount: 0, skippedCount: 2 }` with 0 `audit_logs` queries, and `audit-orphan/scan` 0 orphans on valid Mesin 3 data + 3 orphans on missing refs/member).

## Deferred
- `functions/api/loans/engine1Loans.test.ts` (`BAYAR_SENDIRI` test at lines 1355–1485 and `paid_credit` POS checkout at lines 2152–2160) remains scheduled for `118-13-PLAN.md` Task 3.
- `src/services/orphanAuditService.ts` (client-side `analyzeOrphanRecords` around lines 651–661) still checks `PELUNASAN_BON_TOKO` only against `store_credit_payments` / `sales` when `res.dataset` is present; because `src/services/orphanAuditService.ts` is outside `118-6-PLAN.md` scope, this is logged here for follow-up in Wave 5/6 or gap closure so `/admin/audit-orphan` UI mirrors the backend `flexible_credits` check.
