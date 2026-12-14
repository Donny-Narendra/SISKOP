---
phase: 119
plan: 5
completed_at: 2026-12-14T09:32:05Z
---

# Summary: Plan 119.5 — Active-Member (`ACTIVE`-Only) Guards Across Transaction Endpoints

## Results
- 3/3 tasks completed and committed atomically
- Enforced strict `membership_status === 'ACTIVE'` and `status === 'aktif'` guards across all 5 transaction endpoints (`deposits/batch.ts`, `loans/index.ts`, `loans/repayments.ts`, `flexible-credits/index.ts`, and `pos/checkout.ts`) returning HTTP `403` (`code: 'MEMBER_NOT_ACTIVE'`) for `RESIGNED_DEBT`, `RESIGNED`, `SUSPENDED`, `BLOCKED`, and legacy `nonaktif` members
- Removed obsolete `PENDING_RESIGNED -> READY_TO_RESIGN` auto-update helpers (`appendSingleResignCheckStatement` / `appendBatchResignCheckStatements`) from `functions/api/loans/repayments.ts`, while keeping historical `cancel_pembayaran` and cash-only POS purchases working
- Added `functions/api/__tests__/activeMemberGuards.test.ts` covering all 5 endpoints and cross-cutting `audit_logs` / legacy write invariants
- All verifications passed (`npx vitest run functions/api/__tests__/activeMemberGuards.test.ts` — 5/5 tests, `npx vitest run functions/` — 16 files / 126 tests, `npx tsc -p functions/tsconfig.json --noEmit` exit 0, and static check showing 0 `audit_logs` / `INSERT OR REPLACE` / `PENDING_RESIGNED` / `READY_TO_RESIGN` matches)

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Enforce `ACTIVE`-only guards in `deposits/batch.ts`, `loans/index.ts`, and `loans/repayments.ts` | `167e4455` | ✅ |
| 2 | Enforce `ACTIVE`-only guards in `flexible-credits/index.ts` and `pos/checkout.ts` | `6286f13a` | ✅ |
| 3 | Write Vitest unit tests for active-member guards across all 5 endpoints | `cddec71d` | ✅ |

## Deviations Applied
- [Rule 1 - Bug / Rule 3 - Blocking] Updated 2 obsolete Phase 111 tests in `functions/api/members/syncHooks.test.ts` (`cddec71d`) that previously asserted `repayments.ts` executed `UPDATE anggota ... SET membership_status = 'READY_TO_RESIGN' WHERE ... membership_status = 'PENDING_RESIGNED'` and bumped `sync_versions('anggota')`; replaced them with assertions verifying zero `UPDATE anggota` mutations on normal repayments and `403 MEMBER_NOT_ACTIVE` rejection + zero `anggota` sync bumps for `PENDING_RESIGNED` members.

## Files Changed
- `functions/api/deposits/batch.ts` — Extended `MemberLookupRow`, `AccountLookupRow`, `AccountStateBundle`, `ACCOUNT_SELECT_SQL`, and `prefetchAccountsForItems()` to select `status` and `membership_status`; added `assertDepositMemberIsActive()` check on both `member_id` and `member_deposit_id` paths in `onRequestPost` (`action: 'deposit'`), returning `403 MEMBER_NOT_ACTIVE` for non-`ACTIVE` members while leaving `handleBatchCancelPembayaran` untouched.
- `functions/api/loans/index.ts` — Extended `MemberRow` and `onRequestPost` query (`SELECT id, nrp, nama, status, membership_status FROM anggota WHERE id = ? LIMIT 1`) and enforced `403 MEMBER_NOT_ACTIVE` rejection when `membership_status !== 'ACTIVE'` or `status !== 'aktif'`.
- `functions/api/loans/repayments.ts` — Added `assertRepaymentMemberActive()` / `checkLoanMemberActive()` across `pay`, `bulk_settle`, `pelunasan`, and explicit `batch_fifo` / `matrix_bulk_settle` (`items` & `loan_ids`) paths (including `member_id`-based `batch_fifo` items whose loans are already closed), returning `403 MEMBER_NOT_ACTIVE` for `RESIGNED_DEBT`, `RESIGNED`, and other non-`ACTIVE` statuses; removed `appendSingleResignCheckStatement`, `appendBatchResignCheckStatements`, `paidOutLoans`, and unused `bumpSyncVersion` import while preserving `handleCancelPembayaran`.
- `functions/api/flexible-credits/index.ts` — Extended `MemberLookupRow` and `onRequestPost` query (`SELECT id, nrp, nama, satker, tanggal_lahir, status, membership_status FROM anggota WHERE id = ? LIMIT 1`) and enforced `403 MEMBER_NOT_ACTIVE` (`"Anggota berstatus ${effectiveStatus} tidak diizinkan menambah piutang baru."`) for `BON_TOKO`, `DANA_TALANGAN`, and `BAYAR_SENDIRI`.
- `functions/api/pos/checkout.ts` — Enforced `403 MEMBER_NOT_ACTIVE` when `memberId` is provided and `paidDeposit > 0 || paidCredit > 0` for non-`ACTIVE` members, while preserving general cash purchases (`paidDeposit === 0 && paidCredit === 0`) for both non-members and resigned members.
- `functions/api/__tests__/activeMemberGuards.test.ts` — Created unit integration tests covering all 5 endpoints (`RESIGNED_DEBT`, `RESIGNED`, `SUSPENDED`, `BLOCKED`, `nonaktif`, historical `cancel_pembayaran`, cash-only POS checkout, and zero `audit_logs` / legacy table writes / `READY_TO_RESIGN` queries).
- `functions/api/members/syncHooks.test.ts` — Updated the 2 `repayments.ts` assertions to reflect removal of legacy `PENDING_RESIGNED -> READY_TO_RESIGN` mutations.

## Verification
- `npx vitest run functions/api/__tests__/activeMemberGuards.test.ts` — ✅ Passed (5/5 tests)
- `npx vitest run functions/` — ✅ Passed (16 test files, 126/126 tests)
- `npx tsc -p functions/tsconfig.json --noEmit` — ✅ Passed (exit code 0)
- `Select-String -Path "functions/api/deposits/batch.ts", "functions/api/loans/index.ts", "functions/api/loans/repayments.ts", "functions/api/flexible-credits/index.ts", "functions/api/pos/checkout.ts" -Pattern "audit_logs|INSERT OR REPLACE|PENDING_RESIGNED|READY_TO_RESIGN"` — ✅ Passed (0 matches)

## Deferred
- `functions/api/deposits/transactions.ts` was outside Plan 119.5 `files_modified` scope and was not modified in this diff.
