# Phase 109 Research — Sales History Import, Auto-SKU, Marked Excel Re-Export & Bulk Import Standardization

> Discovery Level: 1.5 | Scope: `src/`, `functions/`, `migrations/`, `.agents/skills/`, `PROJECT_RULES.md`, `scripts/`

---

## 1. Deterministic Auto-SKU (`productService.ts`)

- **File & Functions**:
  - `src/services/productService.ts:52-59` — `fnv1a32(input: string): number` (private 32-bit FNV-1a hash: offset basis `0x811c9dc5`, prime `0x01000193`, unsigned `>>> 0`).
  - `src/services/productService.ts:66-84` — `export function generateDeterministicAutoSku(productName: string, usedSkus: Set<string>): string`.
- **Exact Algorithm & Format**:
  1. `normalizedName = productName.trim().replace(/\s+/g, ' ').toUpperCase()` (`productService.ts:70`)
  2. `slug = normalizedName.replace(/[^A-Z0-9]/g, '').slice(0, 12) || 'ITEM'` (`productService.ts:71`)
  3. `hash4 = fnv1a32(normalizedName).toString(16).toUpperCase().padStart(8, '0').slice(0, 4)` (`productService.ts:72`)
  4. `baseSku = \`AUTO-${slug}-${hash4}\`` (`productService.ts:73`)
  5. Collision resolution: while `usedSkus.has(candidate.toUpperCase())`, append `-2`, `-3`, ...; then `usedSkus.add(candidate.toUpperCase())` (`productService.ts:75-83`).
- **All Current Callers**:
  1. `src/services/productService.ts:190` — inside `importProductsFromExcel()` (Pass 1 collects explicit SKUs into `usedSkus` at lines 174-181; Pass 2 fills blank SKUs at lines 188-191).
  2. `src/services/productExcelService.ts:233` — inside `parseProductUpload()` (Pass 1 collects explicit SKUs into `usedSkus` at lines 203-207; Pass 2 fills blank SKUs and sets `isAutoSku: true` at lines 229-235).
  3. `src/services/productExcelService.test.ts:4,263` — unit tests verifying `^AUTO-{SLUG}-{4HEX}$` and collision avoidance.
- **Reuse Note for Phase 109**: `generateDeterministicAutoSku` is already exported from `src/services/productService.ts:66`. In sales history import, note that **multiple rows in the same Excel file can refer to the same product name with blank SKU** — unlike master product import (where each row is a distinct product), sales history should map `normalizedName -> resolvedAutoSku` so identical blank-SKU item names across invoices share the **same** deterministic SKU rather than getting `-2`, `-3` suffixes! (Collision suffix `-2` should only trigger if a *different* product name or explicit SKU collides with the candidate.)

---

## 2. Sales History Import (`/admin/laporan-retail`)

### 2.1 File Inventory
| Layer | File Path | Key Symbols / Lines |
|---|---|---|
| Page & Modal UI | `src/pages/admin/laporan-retail/index.tsx` | State (`:182-190`), handlers (`:302-372`), Modal JSX (`:1193-1392`), preview summary (`:1282-1309`), progress bar (`:1331-1358`). |
| Excel Parser & Template | `src/utils/retailImporter.ts` | `HEADER_ALIASES` (`:31-39`), `parseExcelSaleDate` (`:59-99`), `parseNumericCell` (`:101-122`), `parseHistoricalSalesExcel` (`:128-237`), `downloadHistoricalSalesTemplate` (`:242-296`). |
| Frontend Service | `src/services/retail-report.service.ts` | `HistoricalSalesImportOptions/Progress/Result` (`:272-291`), `importHistoricalSalesBatch` (`:297-317`). |
| Unit Tests | `src/utils/retailImporter.test.ts` | Parser 5,100+ rows test (`:23-56`), stub error test (`:82-117`). |
| Backend Retail Report | `functions/api/reports/retail.ts` | `onRequestGet` (`:580`). Queries `sales` filtering `s.transaction_date BETWEEN ? AND ?` and `LOWER(COALESCE(s.sale_status, 'completed')) NOT IN ('cancelled', 'parked')` (`:271-272,429-430`). |
| Backend Import Endpoint | **NONE YET** | `importHistoricalSalesBatch()` currently throws `'Impor batch riwayat penjualan historis belum tersedia pada endpoint Cloudflare D1 saat ini.'` (`retail-report.service.ts:314-316`). A new endpoint (e.g., `functions/api/reports/retail-import.ts` or `functions/api/pos/sales/import.ts`) must be created. |

### 2.2 Current 7-Column Parsing Logic (`src/utils/retailImporter.ts`)
- **Columns & Aliases** (`:31-39`): `sku`, `name`, `notaNo` (`no. nota`), `saleDate` (`sale date`), `quantity` (`Sale Quantity`), `salePrice` (`sale price`), `buyPrice` (`buy price`).
- **Reader**: Uses `XLSX.read(buffer, { type: 'array', cellDates: true })` and `XLSX.utils.sheet_to_json` (`:130-141`).
- **Current Skip / Merge Conditions**:
  - **Hard fail if `sku` header missing** (`:162-164`).
  - **Silent skip if `sku` cell is empty** (`:175-179`): increments `skippedRows++` without recording row number, reason, or raw row data (even when `name` is filled!).
  - **Blank `no. nota`**: auto-generates `IMP-${saleDate}-${i + 2}` (`:185`).
  - **Quantity clamping**: `Math.max(1, Math.round(...))` (`:187`) — silently turns `0` or negative/invalid qty into `1` instead of flagging/analyzing!
  - **Grouping**: Merges rows by exact `notaNo` string into `invoiceMap` (`:195-205`). Does **not** check if the same `no. nota` already exists in D1 `sales.sale_number`, nor if the same `no. nota` spans conflicting dates in Excel.
  - **No row-level status/discrepancy analysis**: `ParsedHistoricalSalesResult` (`:21-29`) only returns aggregate counters (`totalItemRows`, `totalInvoices`, `totalOmzet`, `minDate`, `maxDate`, `skippedRows`) — no discrepancy breakdown, no per-row audit trail, no Excel re-export.

### 2.3 Database Schema & Indexes (`migrations/`)
- **`sales`** (`migrations/0003_pos_cashflow_closing.sql:234-261`, `migrations/0009_d1_index_optimization.sql:4`):
  - `id TEXT PRIMARY KEY`
  - `sale_number TEXT NOT NULL UNIQUE` — **UNIQUE constraint already enforced at DB level!** (There is no `invoice_no` or `receipt_number` column on `sales`; `sale_number` is the canonical invoice/nota column.)
  - `member_id`, `cashier_id`, `shift_id` (all nullable FKs)
  - `subtotal`, `discount`, `total_amount`, `paid_cash`, `paid_deposit`, `paid_credit` (INTEGER, default 0)
  - `payment_scheme` CHECK IN `('cash', 'split', 'store_credit')` (default `'cash'`)
  - `sale_status` CHECK IN `('completed', 'parked', 'cancelled', 'paid', 'unpaid')` (default `'completed'`)
  - `transaction_date TEXT NOT NULL DEFAULT (date('now'))` (`YYYY-MM-DD`)
  - `period_year INTEGER`, `period_month INTEGER CHECK (1..12)`
  - `notes TEXT`, `created_at TEXT NOT NULL`
  - **Indexes**: implicit UNIQUE index on `sale_number`, `idx_sales_transaction_date (transaction_date)`, `idx_sales_period_ym (period_year, period_month)`, `idx_sales_member_id`, `idx_sales_shift_id`, `idx_sales_created_at (created_at)`.
- **`sale_items`** (`migrations/0003_pos_cashflow_closing.sql:263-276`):
  - `id`, `sale_id` (FK `sales(id) ON DELETE CASCADE`), `product_id` (nullable FK `products(id) ON DELETE SET NULL`), `product_name`, `qty`, `price`, `buy_price`, `subtotal`, `created_at`.
  - **Indexes**: `idx_sale_items_sale_id`, `idx_sale_items_product_id`.
- **`products`** (`migrations/0003_pos_cashflow_closing.sql:21-38`):
  - `id`, `sku TEXT NOT NULL UNIQUE`, `name`, `category_id`, `unit`, `buy_price`, `sell_price`, `stock`, `min_stock_alert`, `is_active`, `created_at`, `updated_at`.
- **`cash_flow`** (`migrations/0003_pos_cashflow_closing.sql:361-375`):
  - `id`, `direction` (`'in'|'out'`), `amount`, `category` (POS uses `'Penjualan POS'` in `functions/api/pos/checkout.ts:603`), `reference_id` (stores `saleId`), `description`, `transaction_date`, `created_by`, `created_at`.
- **`dashboard_metrics`** (`migrations/0011_dashboard_metrics.sql:7-27` & `functions/lib/dashboardMetrics.ts:457-498`):
  - Singleton row `id = 'default'`. `buildPosSaleMetricUpdate(db, { saleTotal, txDateWib, criticalStockDelta: 0, savingsBelanjaDelta: 0 })` updates `today_pos_revenue` **only** when `txDateWib === getTodayWib()`. For historical sales import, only sum `saleTotal` for newly-inserted invoices whose `transaction_date === getTodayWib()` (or call `safeRecalculateDashboardMetrics(env.DB)` once on final chunk if any today invoice was inserted).
- **Anti-Duplicate `sale_number` Strategy (D1-Efficient)**:
  - Because `sales.sale_number` is `UNIQUE`, backend can pre-check existing `sale_number`s per chunk using **1 chunked `SELECT sale_number FROM sales WHERE sale_number IN (...)`** (chunked to `<= 80` params per query to stay under D1's 100 bind-param limit), skip already-existing `sale_number`s cleanly (reporting them in `skippedDuplicateInvoices` so neither `sales`, `sale_items`, nor `cash_flow` are duplicated!), and use `INSERT OR IGNORE INTO sales ...` as a safety net.
  - Also: **ZERO writes to `stock_movements` and `audit_logs`** for historical sales import (matches UI note at `laporan-retail/index.tsx:1325` and `cloudflare-d1-bulk-import` skill).
  - For missing products referenced by SKU in historical sales: upsert missing SKUs into `products` with `ON CONFLICT(sku) DO NOTHING` (or `INSERT OR IGNORE` with `stock = 0`) in 1 in-memory deduplicated pass per chunk, then resolve `product_id` via 1 `SELECT id, sku FROM products WHERE sku IN (...)`!

---

## 3. ExcelJS Usage & Browser Download Pattern

- **Package Version**: `"exceljs": "^4.4.0"` (`package.json:33`), `"xlsx": "^0.18.5"` (`package.json:41`).
- **Canonical Browser Export Pattern** (`src/utils/mutationExporter.ts:11,112-118,367-382` & `src/utils/retailImporter.ts:242-296`):
  - Dynamic import for bundle efficiency:
    ```ts
    import type ExcelJSType from 'exceljs';
    const ExcelJS = (await import('exceljs')).default;
    const wb: ExcelJSType.Workbook = new ExcelJS.Workbook();
    ```
  - Write & trigger browser download (safe for Vitest/SSR via `typeof document !== 'undefined'`):
    ```ts
    const buf = await wb.xlsx.writeBuffer();
    const blob = new Blob([buf], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body?.appendChild?.(a);
    a.click();
    document.body?.removeChild?.(a);
    URL.revokeObjectURL(url);
    ```
  - Note: `retailImporter.ts:2` currently statically imports `ExcelJS from 'exceljs'` for template generation; dynamic import or existing static import both work, and `ExcelJS` supports `cell.fill` (`argb`), `cell.font`, `sheet.getColumn(...).numFmt = '@'`, and `autoFilter` cleanly for Marked Excel Re-Export.

---

## 4. Inventory of All Other Excel Import Modals & Parsers

| Domain | UI Modal / Page | Parser File & Function | Current Row / Error / Skip Tracking | Preview / Summary UI Location |
|---|---|---|---|---|
| **a) Products** (`/admin/produk`) | `src/pages/admin/ManajemenProduk.tsx:1115-1240` (inline modal) + `src/components/products/ProductImportModal.tsx:15-161` | `src/services/productExcelService.ts:123` (`parseProductUpload`) | Silently skips rows with empty `nama_produk` (`:201`); merges duplicate SKUs via `Map` (`:245`); tracks `autoSkuCount` and `unmatchedCategories[]`. No skipped/duplicate row audit list. | `ManajemenProduk.tsx:1141-1215` & `ProductImportModal.tsx:44-100` |
| **b1) Members — Master Import** (`/admin/anggota`) | `src/pages/admin/ManajemenAnggota.tsx:1800-1980` (inline) & `src/components/members/MemberMigrationModal.tsx:17-120` | `src/utils/memberMigrationParser.ts:347` (`parseMemberImportExcel`), `src/services/memberExcelService.ts:165` (`parseMemberUpload`), `src/utils/memberExcelParser.ts:85` (`parseMemberExcel`) | `parseMemberImportExcel` **throws on first bad row** (`:425,432`). `parseMemberUpload` & `parseMemberExcel` collect `errors: string[]` (`memberExcelService.ts:180-221`, `memberExcelParser.ts:154-192`). | `MemberMigrationModal.tsx:81-110` & `ManajemenAnggota.tsx:1850-1975` |
| **b2) Members — Bulk Lebaran Rate** | `src/components/members/BulkLebaranRateImportModal.tsx:46-320` | `parseMemberLebaranRateExcel` (imported at `:15`) | Tracks `totalRows`, `skippedCount`, `validRows[]`, `invalidRows[]` (`:62-64,150-153`). | `BulkLebaranRateImportModal.tsx` (preview table) |
| **b3) Members — Batch Update Satker** | `src/components/admin/BatchUpdateSatkerModal.tsx:385-510` | Inline ExcelJS parser inside `BatchUpdateSatkerModal.tsx:385-475` | Tracks `willUpdate`, `unchanged`, `NOT_FOUND` (`:230-236`) and `result.errors[]` (`:500`). | `BatchUpdateSatkerModal.tsx` (status counts & table) |
| **c1) Savings — Initial Balance** (`/admin/anggota`) | `src/pages/admin/ManajemenAnggota.tsx:1988-2350` | `src/utils/initialSavingsParser.ts:166` (`parseInitialSavingsExcel`) | Per-row `errorMessage?: string` (unregistered NRP or name mismatch at `:281-306`). | `ManajemenAnggota.tsx:2170-2300` |
| **c2) Savings — Matrix Import** | `src/components/compliance/SavingsMatrixImportModal.tsx:195-465` | `src/utils/savingsMatrixImporter.ts:223` (`parseSavingsMatrixExcel`) | Returns `errors: string[]`, `totalRows`, `totalMutations`, `detectedMonths[]` (`:29-36,393`). | `SavingsMatrixImportModal.tsx:398-460` (`data-testid="parse-summary-panel"`) |
| **c3) Savings & Loans — Batch Updater** | `src/pages/admin/BatchUpdater.tsx:49-310` | `src/services/batchUpdateService.ts:498` (`parseBatchUpdateFile`) | Per-row `status: 'READY' | 'MISMATCH' | 'ERROR'` (`batchUpdateService.ts:22`). | `BatchUpdater.tsx:205-310` |
| **d1) Loans — Initial Balance** (`/admin/anggota`) | `src/pages/admin/ManajemenAnggota.tsx:2375-2665` | `src/utils/initialLoansParser.ts:279` (`parseInitialLoansExcel`) | Per-row `errorMessage?: string` (NRP not found, name mismatch, unknown loan type at `:399-446`). | `ManajemenAnggota.tsx:2510-2625` |
| **d2) Salary / Payroll Deductions** | `src/pages/admin/SalaryImport.tsx:512` (re-exported by `ImportGajiRekening.tsx:1`) | `src/services/salaryImportService.ts:242` (`parseSalaryReconciliationFile`) | Tracks `skippedCount` (unmatched NRP at `:394,445,577`) and `errors: string[]` (`:490,604`). | `SalaryImport.tsx:339-396` |
| **d3) Failed Debits (Gagal Debet)** | `src/components/finance/FailedDebitExportImportModal.tsx:544-740` | `src/utils/failedDebitExcelHelper.ts:465` (`parseFailedDebitImportFile`) | Per-row `status: 'valid' | 'invalid'` + `errorReason?: string`, returns `validRows[]` & `invalidRows[]` (`:52-59,524-599`). | `FailedDebitExportImportModal.tsx:585-670` |
| **e) Categories** (`/admin/kategori`) | `src/pages/admin/ManajemenKategori.tsx:198-211` + `src/components/categories/CategoryImportModal.tsx:1-90` | `src/services/categoryExcelService.ts:66` (`parseCategoryUpload`) | Tracks `newCategories[]` and `duplicateCategories[]` (internal + existing DB duplicates at `:93-134`). | `CategoryImportModal.tsx:40-60` |

**Key Observation**: None of the existing import modals currently have a **Marked Excel Re-Export** button (exporting the uploaded Excel with original columns + `STATUS_IMPORT` / `KETERANGAN_ANALISA` + color-coded row fills so admins can filter/fix/re-upload). Standardizing a shared Marked Excel Re-Export helper (e.g., `src/utils/markedExcelExporter.ts`) + documenting the pattern in `cloudflare-d1-bulk-import` will enable consistent adoption across Sales History Import first and all other importers cleanly.

---

## 5. Validation Scripts, Skills & `PROJECT_RULES.md`

- **`scripts/validate-skills.ps1`** (`:1-68`):
  - Iterates every directory in `.agents/skills/`.
  - Validates: `SKILL.md` exists (`:21`), starts with `---` frontmatter (`:30`), contains `name:` (`:37`) and `description:` (`:44`).
  - Exits `0` if valid, `1` otherwise.
- **`.agents/skills/cloudflare-d1-bulk-import/SKILL.md`** (`:1-35`):
  - Frontmatter (`:1-4`): `name: cloudflare-d1-bulk-import`, `description: ...`.
  - 5 sections currently: (1) Classify Import Type, (2) True Upsert with Dirty-Check, (3) Frontend Sequential Chunking + Deduplication + Progress Bar, (4) Backend In-Memory Lookup Deduplication + `env.DB.batch()` Sub-Batching, (5) Verification Checklist.
  - Ready to add Section 5 (or 5 -> 6): **Pre-Import Discrepancy Analysis & Marked Excel Re-Export Standard** (before Verification Checklist).
- **`PROJECT_RULES.md`** (`:314-338`):
  - Section `## Cloudflare D1 & Edge Resource Efficiency Rules` starts at `:314`.
  - Rule `6. **Bulk Import Standard (\`cloudflare-d1-bulk-import\`):**` is at `:337-338`.

---

## 6. Key Risks & Planning Constraints

1. **No Backend Sales History Import Endpoint Exists Yet**: `importHistoricalSalesBatch` in `src/services/retail-report.service.ts:297-317` is currently a stub throwing an error. Phase 109 must implement the D1 endpoint (e.g., `POST /api/reports/retail/import` or `functions/api/reports/retail-import.ts`) obeying `cloudflare-d1-bulk-import` (chunked `env.DB.batch()` of 50-80 statements, `<= 80` bind params per `IN (...)` query, zero `audit_logs`, zero `stock_movements`).
2. **Existing Test Expects Stub Error**: `src/utils/retailImporter.test.ts:82-117` explicitly asserts that `importHistoricalSalesBatch` throws `'Impor batch riwayat penjualan historis belum tersedia...'`. That test must be updated when wiring the real D1 endpoint.
3. **Blank-SKU Grouping Across Sales Rows**: Unlike `productExcelService.ts`, a sales history Excel can have dozens of rows for the same blank-SKU product name (e.g., `"FOTOCOPY F4"`). Auto-SKU must memoize `normalizedName -> autoSku` per file so all rows for `"FOTOCOPY F4"` resolve to the **exact same** `AUTO-FOTOCOPYF4-XXXX` SKU, matching what `/admin/produk` generates!
4. **D1 `sales.sale_number` UNIQUE Constraint**: `migrations/0003_pos_cashflow_closing.sql:236` enforces `UNIQUE` on `sale_number`. Anti-duplicate checks must run both client-side (within-file grouping/conflict detection) and server-side (1 `SELECT sale_number FROM sales WHERE sale_number IN (...)` per chunk + `INSERT OR IGNORE` guard) so re-importing overlapping periods never errors or double-counts `sale_items`/`cash_flow`.
5. **`dashboard_metrics` Consistency**: Only imported invoices with `transaction_date === getTodayWib()` affect `dashboard_metrics.today_pos_revenue`; historical dates in the past need 0 `dashboard_metrics` writes.
