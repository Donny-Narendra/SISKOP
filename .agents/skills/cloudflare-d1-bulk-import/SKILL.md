---
name: cloudflare-d1-bulk-import
description: Mandatory architecture and code patterns for high-volume Excel/CSV bulk imports on Cloudflare D1 to minimize Row Writes, prevent Worker timeouts, and avoid N+1 lookups.
---

# Cloudflare D1 Ultra-Efficient Bulk Import Skill

Apply this skill whenever building a NEW bulk import feature (`.xlsx`, `.csv`, JSON batch) OR refactoring an existing import endpoint/UI on Cloudflare Pages Functions / Workers + D1.

## 1. Classify the Import Type First
- **Type A — Master Data / Initial Load** (e.g., Products, Members, Customers, Suppliers, Categories):
  - **ZERO writes to `audit_logs` and secondary movement tables** (e.g., `stock_movements`). Write directly to the master table as initial store/master setup.
- **Type B — Financial / Transactional Bulk Import** (e.g., Payroll/Salary Deductions, Collective Payments):
  - Write ONLY to the required accounting/ledger tables (respecting effective `transaction_date`).
  - **ZERO per-row writes to `audit_logs`** (never insert N audit rows for N imported items).

## 2. True Upsert with Dirty-Check (`ON CONFLICT ... DO UPDATE ... WHERE ...`)
- **FORBIDDEN:** `INSERT OR REPLACE` (causes delete + insert = 2x D1 Row Writes) and per-row `SELECT` checks inside loops.
- **REQUIRED:** Use `INSERT INTO <table> (...) VALUES (...) ON CONFLICT(<unique_key>) DO UPDATE SET ... WHERE <at_least_one_column_changed>`.
- Result: New rows cost **1 row write**; re-importing unchanged rows costs **0 row writes**.

## 3. Frontend Sequential Chunking + Deduplication + Progress Bar
- Deduplicate duplicate unique keys (e.g., duplicate `sku`, `nrp`, `code`) in memory on the browser before uploading (keep last valid row).
- Split rows into **sequential HTTP chunks of 250–300 rows per request** (never send thousands of rows in 1 HTTP call, and never fire chunks concurrently to avoid D1 lock contention).
- Render a clear progress indicator in the UI (e.g., `"Mengimpor 1.500 / 6.000 data (25%)..."`).
- After completion, reload ONLY the current paginated page (not the full table) and invalidate any related `localStorage` catalog cache.

## 4. Backend In-Memory Lookup Deduplication + `env.DB.batch()` Sub-Batching
- For relational/lookup columns (e.g., `kategori`, `satker`, `unit`, `brand`), extract unique values from the chunk in memory, fetch existing IDs in **1 single `SELECT`**, insert only missing lookups in **1 `env.DB.batch()`**, and map foreign keys in memory (0 N+1 queries).
- Execute row upserts via `env.DB.batch(statements)` split into sub-batches of **50–80 statements** to stay safely within D1 execution and bound-parameter limits (max 100 bound params per single SQL statement).

## 5. Pre-Import Mismatch Detection & Marked Excel Re-Export (0 D1 Reads/Writes)
- **Row-Level Discrepancy Accounting (`analyzedRows[]`)**: Every `.xlsx`/`.csv` parser MUST preserve row-level tracking starting at Excel row 2 (`excelRowNumber`), accounting for `totalRawRows === valid + skipped + merged` (and `alreadyImported` when pre-checked). Never silently drop rows without recording their reason.
- **Discrepancy Summary + Marked Excel Re-Export (`Export Excel Bertanda (.xlsx)`)**: Whenever skipped, merged/duplicate, invalid, or already-imported rows exist (or in any pre-import discrepancy preview), render a summary card and an **`Export Excel Bertanda (.xlsx)`** button powered by `src/utils/markedExcelAnalysisExporter.ts` (`exportMarkedImportAnalysisExcel`):
  - **2-Sheet Structure**: Sheet 1 (`Semua_Baris_Bertanda`) with all rows + status/reason columns, and Sheet 2 (`Khusus_Baris_Bermasalah`) containing only non-`VALID` rows.
  - **Color Coding**: `#FEE2E2` fill / `#991B1B` font for `SKIPPED`/error rows; `#FEF3C7` fill / `#92400E` font for `MERGED_DUPLICATE` and `ALREADY_IMPORTED` rows.
  - **Sheet Ergonomics**: Frozen top header row (`ySplit: 1`), `autoFilter` on header row, and text formatting (`numFmt: '@'`) for IDs/codes/SKUs/NRP/account/invoice numbers to prevent leading-zero stripping.
  - **0 D1 Reads/Writes**: Generated 100% client-side in the browser via dynamic `import('exceljs')` and Blob download — zero API calls or D1 queries on click.
- **Idempotent Duplicate-Reference Protection (Transactional Imports)**:
  - For transactional imports carrying unique reference numbers (`sale_number`, invoice no., etc.), run 1 lightweight chunked `SELECT <ref_col> FROM <table> WHERE <ref_col> IN (...)` (`<= 80` bind params per sub-batch) pre-import to flag `ALREADY_IMPORTED` rows in the UI and re-export, and skip already-imported records idempotently on the backend (`0` duplicate child/ledger rows).

## 6. Verification Checklist
1. `npx tsc -p functions/tsconfig.json --noEmit` (if `functions/` exists) and `npm run build` exit with `0`.
2. Zero `INSERT OR REPLACE`, zero per-row `SELECT` loops, and zero per-row `audit_logs` inserts in import handlers.
3. Pre-import mismatch summary + `Export Excel Bertanda (.xlsx)` produces a 2-sheet ExcelJS file with 0 D1 reads/writes, and transactional duplicate-reference checks stay `<= 80` bind params per `IN` batch with idempotent backend skip.
4. Tested against local D1 (`--local`) without timeout.
