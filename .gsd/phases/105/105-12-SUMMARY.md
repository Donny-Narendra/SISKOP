---
phase: 105
plan: 12
completed_at: 2026-12-06T22:02:00+07:00
---

# Summary: Withdrawal Report & Shopping Savings Ledger D1 APIs + Migration

**Status:** Complete
**Phase:** 105 — Pencabutan Total Dependensi Supabase, Sinkronisasi Migrasi D1 Cloud, dan Verifikasi Build Produksi SISKOP
**Plan:** 105-12 (Wave 4: Withdrawal Report & Shopping Savings Ledger D1 APIs + Migration)

## Results
- 3/3 tasks completed atomically
- All verifications passed (`tsc -p functions/tsconfig.json --noEmit`, `npm run typecheck`, and Vitest suites)
- Zero `supabase` / `supabaseClient` references across all 8 files in plan scope

## Tasks Completed

| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Create `/api/reports/withdrawals` and `/api/reports/shopping-savings-ledger` endpoints | `c6f56467` | ✅ |
| 2 | Migrate `withdrawalReportService.ts`, `shoppingSavingsLedgerService.ts`, and `BukuBesarBelanja.tsx` | `99d93c45` | ✅ |
| 3 | Update unit tests for `withdrawalReportService`, `shoppingSavingsLedgerService`, and `BukuBesarBelanja` | `f103982e` | ✅ |

### Task Details

1. **Task 1 — Create D1 report APIs (`c6f56467`)**
   - Created `functions/api/reports/withdrawals.ts`:
     - `onRequestGet` validates `data.user` and executes parallel D1 queries for `deposit_types` (`id, code, name, can_be_withdrawn`), `deposit_transactions` (`LOWER(transaction_type) IN ('withdrawal', 'termination')`) joined with `member_deposits`, `deposit_types`, and `anggota` (`tanggal_lahir`, `bank_name`, `bank_account_number`) with optional `start_date`, `end_date`, `deposit_type_id`, `transaction_type`, and `view=types` filters, plus active loan obligation aggregation (`loans` where `LOWER(status) IN ('active', 'approved', 'berjalan', 'disbursed') AND sisa_pinjaman > 0`), returning `{ depositTypes, transactions, activeLoansByMember }`.
   - Created `functions/api/reports/shopping-savings-ledger.ts`:
     - `onRequestGet` validates `data.user` and supports `mode=ledger` (default), `mode=types`, and `mode=sale_detail`.
       - `ledger` resolves Belanja `deposit_types` (`BELANJA`, `SB`, `%belanja%`), queries `deposit_transactions` + `member_deposits` + `anggota` + `users.full_name` (`cashier_name`) alongside completed POS `sales` (`paid_deposit > 0`), computes chronological `running_balance`, `member_running_balance`, `openingBalance`, and global `summary`, and returns `{ items, openingBalance, totalItems, summary, depositTypeIds }`.
       - `sale_detail` resolves POS receipts via `sale_number` or `sale_id` from `sales` + `anggota` + `users` + `sale_items` (mapping D1 `qty`/`price` to `quantity`/`unit_price`).
     - `onRequestPost` validates `data.user` and handles `action === 'sync_orphan_sales'` using `toIntRupiah` and `executeChunkedBatch`: creates missing `BELANJA` `member_deposits` rows, inserts `deposit_transactions` (`withdrawal`, `potong_simpanan_belanja`) for unsynced completed POS sales with `paid_deposit > 0`, and recalculates `member_deposits.balance`.

2. **Task 2 — Migrate services and page (`99d93c45`)**
   - Migrated `src/services/withdrawalReportService.ts`: removed `supabaseClient`, added `apiFetch` calls to `/api/reports/withdrawals?view=types` (`getWithdrawableDepositTypes`) and `/api/reports/withdrawals?...` (`getWithdrawalDetailedLedger`), and preserved all exported types/interfaces, Rupiah formatters, `isLebaran`/`isBelanja`/`categorizeDepositType`, `calculateWithdrawalSummary`, `getWithdrawalSummary`, and `exportWithdrawalReportExcel`.
   - Migrated `src/services/shoppingSavingsLedgerService.ts`: removed `supabaseClient`, added `apiFetch` calls to `/api/reports/shopping-savings-ledger` (`getBelanjaDepositTypeIds`, `syncOrphanSalesToDepositLedger`, `getShoppingSavingsSummary`, `getMemberShoppingLedger`, `getSaleDetailByInvoice`), and preserved all exported types/interfaces, `sanitizeNumber`, and `exportShoppingLedgerToExcel`.
   - Migrated `src/pages/admin/BukuBesarBelanja.tsx`: removed `supabaseClient` and updated `fetchMembers` to call `apiFetch<{ members?: Array<{ id: string; nama?: string | null; nrp?: string | null }> }>('/api/members')`.

3. **Task 3 — Update paired unit tests (`f103982e`)**
   - Removed all `supabaseClient` imports and `vi.mock('.../lib/supabaseClient')` blocks from `src/services/withdrawalReportService.test.ts`, `src/services/shoppingSavingsLedgerService.test.ts`, and `src/pages/admin/BukuBesarBelanja.test.tsx`.
   - Replaced mocks with `vi.mock('.../lib/apiClient', () => ({ apiFetch: vi.fn() }))` covering `/api/reports/withdrawals`, `/api/reports/shopping-savings-ledger`, and `/api/members` while preserving all withdrawal summary, active-loan detection, running-balance, POS receipt detail, and page render assertions.

## Deviations Applied

- **[Rule 3 - Blocking] Restored `@cloudflare/workers-types` in isolated worktree `node_modules`:** The worktree's `node_modules` directory initially lacked `@cloudflare/workers-types`, causing `npx tsc -p functions/tsconfig.json --noEmit` to fail with `TS2688`. Installed `@cloudflare/workers-types@5.20261203.1` with `npm install --no-save --prefer-offline` (leaving `package.json` and `package-lock.json` untouched).

## Files Changed
- `functions/api/reports/withdrawals.ts` — new D1 endpoint for withdrawal report & active loan summary
- `functions/api/reports/shopping-savings-ledger.ts` — new D1 endpoint for shopping savings ledger, sale detail, and orphan POS sync
- `src/services/withdrawalReportService.ts` — migrated from `supabaseClient` to `apiFetch`
- `src/services/shoppingSavingsLedgerService.ts` — migrated from `supabaseClient` to `apiFetch`
- `src/pages/admin/BukuBesarBelanja.tsx` — migrated `fetchMembers` from `supabaseClient` to `/api/members`
- `src/services/withdrawalReportService.test.ts` — migrated mocks to `apiFetch` (23 tests)
- `src/services/shoppingSavingsLedgerService.test.ts` — migrated mocks to `apiFetch` (11 tests)
- `src/pages/admin/BukuBesarBelanja.test.tsx` — migrated `fetchMembers` mock to `apiFetch` (5 tests)

## Verification

All checks run after final edits:
- `npx tsc -p functions/tsconfig.json --noEmit`: ✅ Passed (exit code 0)
- `npm run typecheck` (`tsc --noEmit`): ✅ Passed (exit code 0)
- `npx vitest run src/services/withdrawalReportService.test.ts src/services/shoppingSavingsLedgerService.test.ts src/pages/admin/BukuBesarBelanja.test.tsx src/pages/admin/LaporanPenarikanSimpanan.test.tsx src/pages/admin/BukuBesarBonToko.test.tsx src/components/compliance/SavingsDifferenceAuditModal.test.tsx`: ✅ Passed (6 test files, 66/66 tests passed)
- `npx vitest run src/services/savingsMatrixService.test.ts src/services/savingsMatrixService.lebaran.test.ts`: ✅ Passed (2 test files, 49/49 tests passed)
- `Select-String -Pattern "supabase"` across all 8 modified/created files: ✅ 0 matches (exit code 0)

## Deferred / Boundary Notes
- None — all 3 tasks and downstream regression checks within Plan 105.12 scope passed cleanly.
