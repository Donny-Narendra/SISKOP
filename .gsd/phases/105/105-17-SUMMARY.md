---
phase: 105
plan: 17
completed_at: 2026-12-07T01:52:07Z
duration_minutes: 11
---

# Summary: Plan 105.17: Clean Stale Supabase Mocks in Procurement, Loan & Settlement Tests

## Results
Removed all stale `supabaseClient` imports and mocks across all 8 procurement, retail importer, loan, loan matrix, store credit, and settlement unit test files, replacing them with `vi.mock('../lib/apiClient', () => ({ apiFetch: vi.fn() }))` aligned to the migrated D1 endpoints while preserving all pure Excel parser, THP eligibility, Goods Markup (Murabahah) split/rebalance, FIFO allocation, top-up floor, chronological running debt, cash flow description, and settlement normalization assertions. All 8 test files (`200` tests total) and `npx tsc --noEmit` pass with exit code `0` and zero `supabase` references.

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Update procurement and retail importer test files (`productExcelService.test.ts`, `purchaseInvoiceService.test.ts`, `purchaseService.test.ts`, `retailImporter.test.ts`) to `apiFetch` mocks and D1 service contracts | `33275543` | ✅ |
| 2 | Update loan, store credit, and settlement test files (`loanMatrixService.test.ts`, `loanService.test.ts`, `storeCreditLedgerService.test.ts`, `settlementService.test.ts`) to `apiFetch` mocks and D1 endpoint contracts | `18431dfc` | ✅ |

## Deviations Applied
None — executed as planned across the 8 target test files without modifying any production source files.

## Files Changed
- `src/services/productExcelService.test.ts` — Removed `supabaseClient` and stale `getProduk` mocks; added `apiFetch` mocks for `/api/products` and `/api/products/categories`; aligned template assertions to 8-column `Template Produk` (`kategori` + `Daftar Kategori` sheet) and `POST /api/products` batch upsert behavior while preserving 7-column parse, missing-column validation, and SKU deduplication tests.
- `src/services/purchaseInvoiceService.test.ts` — Replaced `supabase.from`/`supabase.rpc` mocks with `apiFetch` mocks covering `GET /api/products/stock-movements?mode=purchases`, `POST /api/products/stock-movements`, `GET /api/products/stock-movements?product_id=...`, `PBYYMM-XXXX` numbering, existence checks, and `mockFakturList` fallbacks.
- `src/services/purchaseService.test.ts` — Replaced `supabase.from`/`supabase.rpc` mocks with `apiFetch` mocks for `GET /api/audit-logs?table_name=purchases&limit=1000`, aligned `updatePurchaseInvoice` and `recordPurchaseAuditLog` tests to local mock-store execution & UUID sanitization, and preserved all validation and stock delta reconciliation tests.
- `src/utils/retailImporter.test.ts` — Removed `supabaseClient` mock, added `apiFetch` mock, preserved pure Excel date parsing, 5,100-row grouping, and `fetchAllPaged` pagination tests, and updated `importHistoricalSalesBatch` assertions to match current D1 behavior (empty batch returns zero summary; non-empty batch throws D1 endpoint unavailability).
- `src/services/loanMatrixService.test.ts` — Replaced `supabase.from` mocks with `apiFetch` mocks across `/api/loans/matrix`, `/api/loans/:id`, and `/api/loans/repayments` (`pay`, `cancel_payment`, `bulk_settle`, `matrix_bulk_settle`); preserved all matrix KPI, cumulative paid, multi-loan, interactive grid, deficit, full-schedule, YTD compliance, SUSPENDED (`FROZEN`), search, synthetic projection, unlinked FIFO, and mismarked-loan assertions.
- `src/services/loanService.test.ts` — Replaced `supabaseClient` mocks with URL-routing `apiFetch` mocks across `/api/members/:id`, `/api/loans*`, `/api/loans/products`, `/api/loans/repayments`, `/api/loans/active-same-type`, and `/api/deposits/*` (with `clearTierCache()` in `beforeEach`); preserved all pure THP eligibility, Goods Markup split/rebalance, `computeRealRemainingPrincipal`, `computeEarliestUnpaidScheduleInfo`, and validation tests.
- `src/services/storeCreditLedgerService.test.ts` — Replaced `supabase.from` mocks with `apiFetch` mocks for `/api/store-credit` and `/api/store-credit/payments` (`settle`, `pay_schedule`, `kompensasi_potong_shu`); preserved all pure helper tests (`sanitizeNumber`, `extractParentInvoiceFromNotes`, `extractInstallmentPeriodNumber`, `resolvePaymentEffectiveTimestamp`, `isShuOffsetStoreCreditPayment`, `formatStoreCreditCashFlowDescription`).
- `src/services/settlementService.test.ts` — Replaced `supabaseClient` mocks with `apiFetch` mocks for `/api/settlements/preview`, `/api/settlements/process`, and `/api/settlements`; preserved all double-negation prevention, surplus/deficit net settlement, and backward-compatibility wrapper tests.

## Verification
- `npx vitest run src/services/productExcelService.test.ts src/services/purchaseInvoiceService.test.ts src/services/purchaseService.test.ts src/utils/retailImporter.test.ts`: ✅ Passed (`Test Files 4 passed (4)`, `Tests 47 passed (47)`).
- `npx vitest run src/services/loanMatrixService.test.ts src/services/loanService.test.ts src/services/storeCreditLedgerService.test.ts src/services/settlementService.test.ts`: ✅ Passed (`Test Files 4 passed (4)`, `Tests 153 passed (153)`).
- Combined run of all 8 test files post-final-edit: ✅ Passed (`Test Files 8 passed (8)`, `Tests 200 passed (200)`).
- `Select-String` for `supabase` across all 8 test files: ✅ Passed (0 matches).
- `npx tsc --noEmit`: ✅ Passed (exit code `0`).
