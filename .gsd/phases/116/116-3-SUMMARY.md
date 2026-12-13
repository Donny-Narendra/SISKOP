---
phase: 116
plan: 3
completed_at: 2026-12-14T01:17:00+07:00
duration_minutes: 10
---

# Summary: Plan 116.3 — Lebaran Mass Payout, Cancel Pencairan, & POS Belanja Cutover

## Results
- 2/2 tasks completed and committed atomically
- All TypeScript checks (`functions/tsconfig.json` and root `tsconfig.json`), `depositSummaryEngine.test.ts`, production build (`npm run build`), and zero-`audit_logs` / zero-`deposit_transactions`-writes static audits passed

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Create `functions/api/deposits/lebaran-payout.ts` and cut over `lebaran-cycles/*` to Engine 2 (100% payout + cancel pencairan) | `54045256` | ✅ |
| 2 | Cut over `functions/api/pos/checkout.ts`, align `store-credit/index.ts`, and stop `deposit_transactions` writes in `shopping-savings-ledger.ts` | `eb50792d` | ✅ |

## Deviations Applied
None — executed as planned.

## Files Changed
- `functions/api/deposits/lebaran-payout.ts` — Created dedicated Engine 2 (`PENCAIRAN_MASSAL`) Lebaran payout endpoint (`GET`, `POST`, `DELETE`) with `requireAdmin` on mutations, `?satker=` simulation preview, 100% balance disbursement to `Rp 0` via `applyLebaranMassPayout`, 1 consolidated `cash_flow` row per batch/Satker (`reference_id = payoutRef`, default `cycleId` or `LBR-${payoutDate}-${satkerSlug}`), per-member & per-cycle `cancel_pencairan` via `cancelLebaranPayout` + `decrementOrDeleteConsolidatedCashFlow` (setting cycle `status = 'REJECTED'` when remaining amount reaches `0`), `sync_versions('member_deposits')` bumps, 0 `audit_logs`, and 0 `deposit_transactions` queries/writes.
- `functions/api/deposits/lebaran-cycles.ts` — Removed `writeAuditLog` import and all 6 `writeAuditLog` calls across `POST`, `PUT`/`PATCH`, and `DELETE`; cut over `computeLebaranSimulation(db, cutOffDate?, satker?)` to read `member_deposits` joined with `deposit_types` (`usage_mode = 'PENCAIRAN_MASSAL'` or Lebaran code fallback) and active `anggota` (`md.status = 'ACTIVE'`, `md.balance > 0`) for 100% payout preview with `monthly_summary_json` breakdown and 0 queries to `deposit_transactions`; exported shared Engine 2 Lebaran hydration/payout helpers.
- `functions/api/deposits/lebaran-cycles/execute.ts` — Removed `writeAuditLog` and `deposit_transactions` writes; migrated 100% mass payout execution to `applyLebaranMassPayout` + `buildUpdateMemberDepositEngineStmt` via `executeChunkedBatch`, 1 consolidated `cash_flow` row (`reference_id = cycleId`), and `sync_versions('member_deposits')` bump.
- `functions/api/deposits/lebaran-cycles/replay.ts` — Removed `writeAuditLog` and all `deposit_transactions` deletes/inserts/queries; adapted timeline replay to reconstruct `lebaran_disbursement_items` and recalculate `member_deposits` summaries chronologically from `monthly_summary_json` + `lebaran_disbursement_cycles` via `executeChunkedBatch` and `sync_versions('member_deposits')` bump.
- `functions/api/pos/checkout.ts` — Removed `writeAuditLog` import/call and section `F` (`INSERT INTO deposit_transactions`); updated step 3 (`paidDeposit > 0 && memberId`) to prioritize `usage_mode = 'KHUSUS_BELANJA_POS'` and hydrate `DepositEngineState`, run `applyPosBelanjaSpend` inside the retry loop (preserving `paid: true` compliance), execute atomic `UPDATE member_deposits SET balance = balance - ?, total_out_all_time = ?, monthly_summary_json = ?, yearly_summary_json = ?, updated_at = ? WHERE id = ? AND balance >= ?` with HTTP `409` on `changes === 0` prior to `sales`/`products` batch writes + compensating rollback on `sales`/`products` conflict, keep `cash_flow` gated strictly to `effectivePaidCash > 0`, and skip `sync_versions('member_deposits')` bump.
- `functions/api/store-credit/index.ts` — Updated `mode === 'member-financials'` `belanjaRow` query to prioritize `dt.usage_mode = 'KHUSUS_BELANJA_POS'` (with `BELANJA`/`SB` fallback) and filter active `member_deposits` (`COALESCE(md.is_terminated, 0) = 0` and `status = 'ACTIVE'`), with 0 `audit_logs` queries/writes.
- `functions/api/reports/shopping-savings-ledger.ts` — Kept `onRequestGet` read-only against the `deposit_transactions` archive merged with `sales` (`paid_deposit > 0`), and replaced `onRequestPost` (`action === 'sync_orphan_sales'`) with a safe no-op returning `{ success: true, syncedCount: 0, archived: true }` so viewing Buku Besar Belanja never writes to `deposit_transactions` or overwrites Engine 2 balances.

## Verification
- `npx tsc -p functions/tsconfig.json --noEmit`: ✅ Passed (exit 0)
- `npx tsc --noEmit`: ✅ Passed (exit 0)
- `npx vitest run src/shared/engines/depositSummaryEngine.test.ts`: ✅ Passed (`1 test file, 3 tests passed`)
- `npm run build`: ✅ Passed (`vite build` exit 0)
- Static audit (`Select-String` across all 7 modified/created files): ✅ 0 `writeAuditLog` calls, 0 `audit_logs` queries/writes, 0 `deposit_transactions` inserts/updates/deletes (only read-only archive `SELECT` in `shopping-savings-ledger.ts` `onRequestGet`), 0 `INSERT OR REPLACE` / `DROP TABLE`, and 0 `sync_versions('member_deposits')` bumps in `pos/checkout.ts`.

## Deferred
- Adding dedicated backend Vitest handler suites for `lebaran-payout.ts`, `lebaran-cycles/execute.ts`, and `pos/checkout.ts` is covered by Plan `116-9` (`116-9-PLAN.md`) and was intentionally left out of scope for this plan.
