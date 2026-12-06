---
phase: 105
plan: 16
completed_at: 2026-12-06T18:56:00Z
duration_minutes: 15
---

# Summary: Plan 105.16 — Clean Stale Supabase Mocks in Auth, UI, POS & Retail Tests

## Results
- 2 tasks completed atomically (`3` commits including `1` Rule 1 TypeScript fix commit)
- Zero `supabaseClient` imports or `vi.mock('.../supabaseClient')` calls remain across all 8 target test files
- All 8 test files (`217/217` tests) pass via `npx vitest run` and `npx tsc --noEmit` exits `0`

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Update auth, POS modal, and admin page test files (`LoginForm.test.tsx`, `BukaKasirModal.test.tsx`, `BukuBesarBonToko.test.tsx`, `laporan-keuangan/index.test.tsx`, `PengajuanPinjaman.test.tsx`) | `601d122e` | ✅ |
| - | [Rule 1 Fix] Remove non-existent `depositComponents` property from `CashFlowTransaction` test mock in `laporan-keuangan/index.test.tsx` | `1fec6a3d` | ✅ |
| 2 | Update `posCheckoutService.test.ts`, `cashierShiftService.test.ts`, and `retailReport.test.ts` to `apiFetch` / `ApiError` mocks | `6c64d034` | ✅ |

## Deviations Applied
- **[Rule 1 - Bug] Aligned `LoginForm.test.tsx` with `LoginForm.tsx` D1 router, `useAuth()`, and initial SSR markup**: `LoginForm.tsx` calls `useLocation()`, `useNavigate()`, `useAuth()`, and `apiFetch('/api/auth/setup')`, and renders `checkingSetup = true` (`Memeriksa status sistem...`) with the `account_balance` fallback icon on initial SSR render before `useEffect` runs. Added `MemoryRouter`, mocked `useAuth` and `apiFetch`, and aligned SSR render assertions to the live D1 component.
- **[Rule 1 - Bug] Removed invalid `depositComponents` field from `CashFlowTransaction` mock in `src/pages/admin/laporan-keuangan/index.test.tsx`**: `npx tsc --noEmit` flagged `TS2353` because deposit component chips are derived from `deskripsi` via `parseMemberDepositDescriptionComponents`. Removed the extra mock field in `1fec6a3d` so full typecheck passes cleanly.

## Files Changed
- `src/components/auth/LoginForm.test.tsx` - Removed `supabaseClient` mock; added `MemoryRouter`, `useAuth`, and `apiFetch` mocks; verified `3` SSR tests.
- `src/components/pos/BukaKasirModal.test.tsx` - Replaced `supabaseClient` mock with `useOptionalAuth` mock (`../../contexts/AuthContext`); kept all `5` role/cancel/logout render assertions.
- `src/pages/admin/BukuBesarBonToko.test.tsx` - Replaced `supabaseClient` mock with `apiFetch` mock returning `/api/members` payload; kept all `9` page render assertions.
- `src/pages/admin/PengajuanPinjaman.test.tsx` - Replaced unused `supabaseClient` mock with `apiFetch` mock; kept all `62` form/THP/eligibility assertions.
- `src/pages/admin/laporan-keuangan/index.test.tsx` - Removed `supabaseClient` import & mock; updated `35` report/carry-forward/SHU tests to mock `apiFetch('/api/reports/financial?...')` while preserving all pure-helper, export, and SSR UI tests (`93` tests total).
- `src/services/posCheckoutService.test.ts` - Replaced `supabaseClient` RPC/table mocks with `apiFetch` + `ApiError` mocks verifying `/api/pos/checkout`, non-member cash-only guard, credit/deposit limit checks, cash change deduction on local shift cache, `store_credit_tenor`, and `transactionDate` propagation (`14` tests).
- `src/services/cashierShiftService.test.ts` - Replaced `supabaseClient` mocks with `apiFetch` + `ApiError` mocks verifying `/api/pos/shifts` (POST/GET/PATCH), localStorage fallback on `getActiveShift`/`getShiftSalesSummary`/`getShiftHistory`, cash variance & drawer isolation, and clean `PATCH` body (`18` tests).
- `src/services/retailReport.test.ts` - Replaced `supabaseClient` mocks with `apiFetch` + `ApiError` mocks verifying `/api/reports/retail` (`eod`, `shifts`, `fast_moving`, `stock_valuation`), `getShiftHistory` fallback, `enrichShiftsWithLiveCashSales`, `getSaleReceiptDetail` (`/api/pos/sales/:id`), and `sanitizeNumber` / `MAX_SINGLE_ITEM_VALUATION` (`13` tests).

## Verification
- `npx vitest run src/components/auth/LoginForm.test.tsx src/components/pos/BukaKasirModal.test.tsx src/pages/admin/BukuBesarBonToko.test.tsx src/pages/admin/laporan-keuangan/index.test.tsx src/pages/admin/PengajuanPinjaman.test.tsx src/services/posCheckoutService.test.ts src/services/cashierShiftService.test.ts src/services/retailReport.test.ts`: ✅ Passed (`8` test files, `217/217` tests passed)
- `npx tsc --noEmit`: ✅ Passed (exit code `0`)
- Legacy `supabase` search across all 8 modified test files (`Select-String ... -Pattern "supabase"`): ✅ `0` matches

## Deferred
- `src/services/retail-report.service.ts` lines `12-15` still contain a legacy Supabase/PostgREST comment (`fetchAllPaged`); out of scope for Plan 105.16 and tracked separately in Wave 5 comment-cleanup work.
