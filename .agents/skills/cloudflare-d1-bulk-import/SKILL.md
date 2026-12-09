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

## 5. Verification Checklist
1. `npx tsc -p functions/tsconfig.json --noEmit` (if `functions/` exists) and `npm run build` exit with `0`.
2. Zero `INSERT OR REPLACE`, zero per-row `SELECT` loops, and zero per-row `audit_logs` inserts in import handlers.
3. Tested against local D1 (`--local`) without timeout.
