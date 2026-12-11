---
phase: 110
plan: 7
completed_at: 2026-12-11T06:52:00Z
---

# Summary: Plan 110.7 — Frontend Fiscal-Year Month Dropdown, Opening Balance Source UI & Full Verification

## Results
- 3 tasks completed atomically (3 commits)
- Replaced `"Bulan Ini"` quick-filter pill in `src/pages/admin/laporan-keuangan/index.tsx` with a running fiscal-year `<select>` dropdown (`data-testid="fiscal-month-select"`) and dynamic `"Tahun {filteredFiscalYear}"` preset button (`data-testid="quick-preset-fiscal-year"`)
- Added `formatOpeningBalanceSubtext` and `data-testid="vault-monthly-summary-badge"` on the `"Saldo Kas Bersih Brankas"` card while preserving 100% compatibility with existing fallback subtext and `data-testid="vault-archive-sync-badge"`
- Added unit & SSR UI tests in `src/pages/admin/laporan-keuangan/index.test.tsx` (98 tests passing)
- Full verification (`npm run typecheck:functions`, `npm run typecheck`, `npx vitest run`, `npm run build`, local D1 migrations check, and production `INSERT OR REPLACE` scan) passed with exit code 0

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Replace `"Bulan Ini"` pill with Fiscal-Year Month Dropdown and dynamic Year preset in `index.tsx` | `4b6e1f76` | ✅ |
| 2 | Display opening balance source indicator on `"Saldo Kas Bersih Brankas"` card in `index.tsx` | `354c41c8` | ✅ |
| 3 | Add unit & SSR UI tests in `index.test.tsx` and run full Phase 110 verification | `f6717bea` | ✅ |

## Deviations Applied
None — executed as planned.

## Files Changed
- `src/pages/admin/laporan-keuangan/index.tsx` — Extended `CashFlowData` and `FinancialReportApiResponse` with `balanceSource`, `openingBalanceSourceLabel`, and `recalculatedFromMonth`; added exported pure helpers `getFiscalMonthDateRange`, `resolveSelectedFiscalMonth`, `buildFiscalMonthOptions`, and `formatOpeningBalanceSubtext`; replaced `'Bulan Ini'` / `'Tahun 2026'` presets with `quick-preset-today`, `fiscal-month-select` (`Januari`..`currentMonth` for the running fiscal year, `1..12` for past closed years, `"Pilih Bulan..."` for custom/full-year ranges), and dynamic `quick-preset-fiscal-year` (`Tahun ${filteredFiscalYear}`); preserved new fields in `fetchData` and updated the `"Saldo Kas Bersih Brankas"` card subtext and `vault-monthly-summary-badge`.
- `src/pages/admin/laporan-keuangan/index.test.tsx` — Added 5 unit and SSR test cases covering `getFiscalMonthDateRange`, `buildFiscalMonthOptions`, `resolveSelectedFiscalMonth`, `formatOpeningBalanceSubtext`, and SSR rendering of `fiscal-month-select`, dynamic `Tahun {year}`, `FISCAL_MONTHLY_SUMMARY` subtext, `vault-monthly-summary-badge`, `vault-archive-sync-badge` precedence, and `"Pilih Bulan..."` fallback.

## Verification
- `npm run typecheck:functions` (`tsc -p functions/tsconfig.json --noEmit`): ✅ Passed (exit code 0)
- `npm run typecheck` (`tsc --noEmit`): ✅ Passed (exit code 0)
- `npx vitest run`: ✅ Passed (138 test files passed, 1975 tests passed)
- `npx vitest run src/pages/admin/laporan-keuangan/index.test.tsx`: ✅ Passed (98 tests passed)
- `npm run build` (`vite build`): ✅ Passed (2310 modules transformed, built in 1.44s)
- `INSERT OR REPLACE` check across `functions/` & `migrations/`:
  - Note: scanning all `*.ts` files matched the negative assertion `expect(call.sql.toUpperCase()).not.toContain('INSERT OR REPLACE')` at `functions/api/reports/financial.test.ts:983`.
  - Scanning all non-test `.ts` and `.sql` files across `functions/` & `migrations/`: ✅ Passed (`OK: ZERO INSERT OR REPLACE IN PRODUCTION CODE & MIGRATIONS`, exit code 0)
- `npx wrangler d1 migrations list siskop-db --local`: ✅ Passed (`No migrations to apply!`, exit code 0)
- UI changes verified via SSR `renderToStaticMarkup` tests in Vitest (no live browser screenshot captured in headless executor session).

## Deferred
None.
