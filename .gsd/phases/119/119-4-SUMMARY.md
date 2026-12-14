---
phase: 119
plan: 4
completed_at: 2026-12-14T09:26:00Z
---

# Summary: Plan 119.4 — `SISA_KLIRING` Auto-Transition (`RESIGNED_DEBT` <-> `RESIGNED`), Orphan Audit, & Dashboard Metrics

## Results
- 3/3 tasks completed and committed atomically
- Wired atomic `RESIGNED_DEBT` <-> `RESIGNED` membership status transitions + `sync_versions('anggota')` bumps into single, batch, and cancel `SISA_KLIRING` installment paths in `functions/api/flexible-credits/installments.ts`
- Updated `functions/api/audit-orphan/scan.ts` to query `member_settlements` + `anggota.membership_status` and accept Phase 119 clearance/residual references without false positives
- Updated `functions/lib/dashboardMetrics.ts` to read Engine 2 `member_deposits` (`monthly_summary_json` & `balance`) while excluding `RESIGNED_DEBT` from active member counts and commitments (with safe legacy fallback only when `monthly_summary_json` is `'{}'`)
- All verifications passed (`npx vitest run functions/api/flexible-credits/__tests__/sisaKliringTransition.test.ts` — 5/5 tests, `npx vitest run functions/` — 15 files / 121 tests, `npx tsc -p functions/tsconfig.json --noEmit` exit 0, and static check showing 0 `audit_logs` / `INSERT OR REPLACE` matches)

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Add atomic `RESIGNED_DEBT` <-> `RESIGNED` transitions to `flexible-credits/installments.ts` | `d8f1452a` | ✅ |
| 2 | Update `audit-orphan/scan.ts` and `dashboardMetrics.ts` for `member_settlements`, `RESIGNED_DEBT`, and 3-engine parity | `b4d4733e` | ✅ |
| 3 | Add Vitest tests in `functions/api/flexible-credits/__tests__/sisaKliringTransition.test.ts` | `d56dfe37` | ✅ |

## Deviations Applied
- [Rule 3 - Blocking] Updated the mock D1 query matcher in `functions/api/loans/engine1Loans.test.ts` so `audit-orphan/scan.ts`'s `SELECT id, nrp, nama, status, membership_status FROM anggota` selector matches the test harness alongside the earlier selector (`b4d4733e`).

## Files Changed
- `functions/api/flexible-credits/installments.ts` — Added `buildUpgradeResignedDebtToResignedStmt` and `buildRevertResignedToResignedDebtStmt`; atomically appends `anggota` status updates and `bumpSyncVersionStmt(..., 'anggota')` to the same batch in single installment (`handleFlexibleCreditInstallmentPost`), batch installment (`executeBatchInstallments`), and cancel installment (`executeCancelInstallment`) only when `credit_type === 'SISA_KLIRING'` crosses `ACTIVE <-> PAID`; returns `membershipStatusUpdated` in JSON responses when triggered; zero `audit_logs` queries/writes.
- `functions/api/audit-orphan/scan.ts` — Added `member_settlements` parallel scan (`SELECT id, member_id, residual_credit_id FROM member_settlements`) and `membership_status` in `anggota` scan; added `validSettlementIds`, `validSettlementMemberIds`, and `CLEARANCE_CASH_FLOW_CATEGORIES` (`KLIRING_ANGGOTA_KELUAR`, `PELUNASAN_DEFISIT_KLIRING`, `PEMBAYARAN_ANGSURAN_SISA_KLIRING`, `PEMBAYARAN_TITIPAN_SHU`) plus `PELUNASAN_SISA_KLIRING` / `KOMPENSASI_KLIRING` recognition so Phase 119 clearances and `RESIGNED_DEBT` + `SISA_KLIRING` accounts produce 0 false positives.
- `functions/lib/dashboardMetrics.ts` — Replaced unconditional `deposit_transactions` aggregations in `recalculateDashboardMetrics` with a single active `member_deposits` + `anggota` + `deposit_types` query (`LOWER(COALESCE(a.status, '')) = 'aktif' AND UPPER(COALESCE(a.membership_status, 'ACTIVE')) = 'ACTIVE' AND UPPER(COALESCE(md.status, 'ACTIVE')) = 'ACTIVE' AND COALESCE(md.is_terminated, 0) = 0`), reading `balance` and `monthly_summary_json[currentPeriodWib]` (`paid` / `in`) via `parseDepositSummaryJson`, falling back to chunked `deposit_transactions` aggregation only when `monthly_summary_json` is `'{}'`, and adding a `SISA_KLIRING` guard alongside `membershipUpper !== 'ACTIVE'`.
- `functions/api/loans/engine1Loans.test.ts` — Expanded mock D1 `anggota` selector to match `SELECT id, nrp, nama, status, membership_status FROM anggota`.
- `functions/api/flexible-credits/__tests__/sisaKliringTransition.test.ts` — Added 5 comprehensive integration tests covering partial `SISA_KLIRING` installment, single/route-delegated/batch full payoff (`RESIGNED_DEBT -> RESIGNED` + `sync_versions` atomicity), `cancel_installment` + `DELETE /:id/installments` revert (`RESIGNED -> RESIGNED_DEBT`), `400 SISA_KLIRING_ADDITION_FORBIDDEN`, `audit-orphan/scan` 0 false-positive verification, `recalculateDashboardMetrics` Engine 2 parity + `RESIGNED_DEBT` exclusion + legacy `'{}'` fallback, and 0 `audit_logs` / legacy writes.

## Verification
- `npx vitest run functions/api/flexible-credits/__tests__/sisaKliringTransition.test.ts` — ✅ Passed (5/5 tests)
- `npx vitest run functions/` — ✅ Passed (15 test files, 121/121 tests)
- `npx tsc -p functions/tsconfig.json --noEmit` — ✅ Passed (exit code 0)
- `git grep -n "audit_logs\|INSERT OR REPLACE" functions/api/flexible-credits/installments.ts functions/api/audit-orphan/scan.ts functions/lib/dashboardMetrics.ts` — ✅ Passed (0 matches)

## Deferred
- Client-side `analyzeOrphanRecords` mirror in `src/services/orphanAuditService.ts` still uses the pre-119 `KLIRING_ANGGOTA_KELUAR` check when `scanAllOrphanRecords()` processes `res.dataset` client-side; left out of diff to stay strictly within Plan 119.4 scope.
