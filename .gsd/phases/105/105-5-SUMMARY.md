---
phase: 105
plan: 5
completed_at: 2026-12-06T17:28:24+07:00
duration_minutes: 5
---

# Summary: Plan 105.5 — Voluntary Savings Service, Withdrawal Modal, Rekening Koran & Related Tests

## Results
- 3/3 tasks completed atomically with per-task commits
- TypeScript check, Vite production build, and targeted Vitest suites passed with zero remaining `supabaseClient` references across all 5 plan-scoped files

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Migrate `voluntarySavingsService.ts` to D1 APIs | `0b15c8fa` | ✅ |
| 2 | Migrate `VoluntaryWithdrawalModal.tsx` and `RekeningKoranSimpanan.tsx` to `useAuth()` and D1 | `8d0f7841` | ✅ |
| 3 | Remove stale `supabaseClient` mocks in `CycleRecipientsModal.test.tsx` and `LebaranDatesTab.test.tsx` | `156aa699` | ✅ |

## Deviations Applied
None — executed as planned.

## Files Changed
- `src/services/voluntarySavingsService.ts` — Removed `supabaseClient` import, `fetchAllPaged` PostgREST loop, and `isPostgrestColumnError`; migrated `getAdditionalDepositProducts` to `GET /api/deposits/types`, `getMembersWithAdditionalSavingsSummary` to `GET /api/members?status=aktif` + `GET /api/deposits?view=all` (using transaction net sums with `accounts.balance` fallback), `getMemberProductStatement` to `GET /api/deposits?view=all&member_id=...&deposit_type_id=...` with chronological ASC sorting and running balance computation, `getMemberActiveLoanSummary` to `GET /api/loans?member_id=...&status=ACTIVE` (`sisa_pinjaman > 0`), and `recordVoluntaryDeposit` / `recordVoluntaryWithdrawal` to `generateNextCompactRegister(...)` + `POST /api/deposits/transactions` (server handles atomic balance guard, `cash_flow`, and `audit_logs`).
- `src/components/members/VoluntaryWithdrawalModal.tsx` — Replaced `supabaseClient` with `useAuth()` (`const { user } = useAuth()`), updated `generateNextCompactRegister({ table: 'deposit_transactions', column: 'reference_no', prefix: 'KS' })` call without `supabase`, and replaced `await supabase.auth.getUser()` with `userId: user?.id`.
- `src/pages/admin/RekeningKoranSimpanan.tsx` — Replaced `supabaseClient` with `useAuth()` (`const { user } = useAuth()`) and replaced `await supabase.auth.getUser()` with `userId: user?.id` in `handleSubmitDeposit`.
- `src/pages/admin/penarikan-simpanan/CycleRecipientsModal.test.tsx` — Removed `vi.mock('../../../lib/supabaseClient', ...)` and mocked `../../../services/bulkWithdrawalService` (`getCycleRecipients`, `resolveCycleEffectiveDate`, `formatCycleDisplayDate`) without altering UI assertions.
- `src/pages/admin/penarikan-simpanan/LebaranDatesTab.test.tsx` — Removed `vi.mock('../../../lib/supabaseClient', ...)` and mocked `../../../services/bulkWithdrawalService` (`getLebaranDisbursementCycles`, `getCycleRecipients`, `resolveCycleEffectiveDate`, `formatCycleDisplayDate`) without altering UI assertions.

## Verification
- `npm run typecheck` (`tsc --noEmit`): ✅ Passed (exit code 0)
- `npx vitest run src/pages/admin/penarikan-simpanan/CycleRecipientsModal.test.tsx src/pages/admin/penarikan-simpanan/LebaranDatesTab.test.tsx`: ✅ Passed (2 files, 3/3 tests passed)
- `npm run build` (`vite build`): ✅ Passed (exit code 0, `dist/index.html` restored afterwards to keep diff scoped)
- `Select-String -Pattern "supabase" -SimpleMatch` across all 5 modified files: ✅ Passed (0 matches)

## Deferred
- `src/services/bulkWithdrawalService.ts` still imports `supabaseClient` (scheduled for migration in parallel Plan `105.4`); `CycleRecipientsModal.test.tsx` and `LebaranDatesTab.test.tsx` mock `bulkWithdrawalService` directly so they stay isolated and green before and after `105.4` merges.
