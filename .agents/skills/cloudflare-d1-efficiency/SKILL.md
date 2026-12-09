---
name: cloudflare-d1-efficiency
description: Standards and code patterns for minimizing Cloudflare D1 row writes, row reads, and query counts in Cloudflare Workers/Pages Functions and SPAs.
---

# Cloudflare D1 Efficiency Skill

Permanent engineering standards and reusable code patterns for keeping Cloudflare D1 consumption (**Rows Written**, **Rows Read**, and **Queries**) minimal and predictable across Cloudflare Pages Functions / Workers and React SPAs.

## When to Use

Activate this skill whenever:
- Creating or modifying API endpoints in `functions/` that read from or write to D1 (`env.DB`).
- Adding auth polling, heartbeats, forms, carts, or autosave behavior in `src/`.
- Building admin tables, search inputs, POS screens, or financial/operational reports.
- Authoring SQLite/D1 migrations in `migrations/`.

---

## Core Rules (5 Mandatory Guardrails)

1. **Zero Periodic Writes**: Auth/session checks (`/api/auth/heartbeat`, `/api/auth/me`, `_middleware.ts`) must be 100% read-only (`SELECT`). Never write timestamps on poll. Session writes happen only on Login and Logout. Frontend polling interval `>= 60_000` ms (`120_000` ms recommended), gated by `document.visibilityState === 'visible'`, with route-check cooldown `>= 15_000` ms.
2. **Dirty-Check Bulk Updates**: Every bulk `UPDATE` must include a `WHERE` clause comparing old vs new values so unchanged rows are not rewritten.
3. **Atomic Batching & True Upserts**: Never use `INSERT OR REPLACE`. Use `INSERT ... ON CONFLICT(...) DO UPDATE SET ... WHERE <dirty check>` and chunk multi-row writes with `env.DB.batch([...])` (`<= 25–40` statements per batch).
4. **Local-First Caching, Pagination, & Anti N+1**: High-frequency search/POS screens must cache active items client-side (0 D1 queries per keystroke/scan). Admin tables must use server-side pagination (`LIMIT ? OFFSET ?` + `SELECT COUNT(*)`) and `>= 400ms` search debounce. Eliminate N+1 loops and duplicate mount fetches.
5. **Index Discipline & Local Isolation**: Index date filters, foreign keys, and lookup references; drop redundant autoindex duplicates and low-cardinality 2–3 value indexes (`is_active`, `direction`). Keep `wrangler.toml` D1 binding consistent (`DB`) and always test migrations with `--local` first.

---

## Reference Code Patterns

### 1. Read-Only Session Heartbeat & Frontend Polling

```ts
// Backend: functions/api/auth/heartbeat.ts (100% SELECT, zero UPDATE)
const row = await env.DB.prepare(
  'SELECT id, active_session_id, is_active FROM users WHERE id = ? LIMIT 1'
)
  .bind(payload.sub)
  .first<{ id: string; active_session_id: string | null; is_active: number }>();
```

```ts
// Frontend: AuthContext.tsx
export const SESSION_HEARTBEAT_INTERVAL_MS = 120_000;
export const SESSION_ROUTE_CHECK_COOLDOWN_MS = 15_000;

const intervalId = window.setInterval(() => {
  if (document.visibilityState !== 'visible') return;
  void verifyActiveSession({ respectCooldown: true });
}, SESSION_HEARTBEAT_INTERVAL_MS);
```

### 2. Dirty-Check Bulk `UPDATE`

```sql
UPDATE anggota
SET satker = ?, updated_at = ?
WHERE id = ?
  AND COALESCE(satker, '') != COALESCE(?, '');
```

### 3. True Upsert (`ON CONFLICT DO UPDATE ... WHERE`) + Chunked Batch

```sql
INSERT INTO system_settings (key, value, updated_at)
VALUES (?, ?, ?)
ON CONFLICT(key) DO UPDATE SET
  value = excluded.value,
  updated_at = excluded.updated_at
WHERE system_settings.value IS NOT excluded.value;
```

```ts
// Chunked D1 batching (<= 40 statements per batch)
export async function executeChunkedBatch(
  db: D1Database,
  statements: D1PreparedStatement[],
  chunkSize = 40
): Promise<D1Result[]> {
  const results: D1Result[] = [];
  for (let i = 0; i < statements.length; i += chunkSize) {
    const chunk = statements.slice(i, i + chunkSize);
    results.push(...(await db.batch(chunk)));
  }
  return results;
}
```

### 4. Local-First POS Catalog Cache

```ts
const POS_CATALOG_CACHE_KEY = 'siskop_pos_catalog_cache_v1';

// Load active in-stock items once on mount or manual Refresh
const res = await apiFetch<{ products?: Produk[] }>(
  '/api/products?active_only=true&in_stock=true',
  { method: 'GET' }
);
// Filter locally on every keystroke/barcode scan (0 D1 queries)
// Deduct stock locally on checkout success and update localStorage cache
```

### 5. Server-Side Pagination + 400ms Debounce

```ts
// Backend: LIMIT ? OFFSET ? + SELECT COUNT(*)
const [countRow, res] = await Promise.all([
  env.DB.prepare(`SELECT COUNT(*) AS total FROM products p ${whereSql}`)
    .bind(...bindings)
    .first<{ total: number }>(),
  env.DB.prepare(`SELECT ... FROM products p ${whereSql} ORDER BY p.name ASC LIMIT ? OFFSET ?`)
    .bind(...bindings, limit, offset)
    .all(),
]);
```

```ts
// Frontend: >= 400ms debounce before querying backend
useEffect(() => {
  const timer = window.setTimeout(() => {
    setDebouncedSearchQuery(searchQuery);
    setCurrentPage(1);
  }, 400);
  return () => window.clearTimeout(timer);
}, [searchQuery]);
```

### 6. Index Balance Audit (SQLite / D1)

```sql
-- Add essential read/join indexes
CREATE INDEX IF NOT EXISTS idx_cash_flow_reference_id ON cash_flow (reference_id);
CREATE INDEX IF NOT EXISTS idx_deposit_tx_transaction_date ON deposit_transactions (transaction_date);

-- Drop low-cardinality / redundant indexes to prevent write amplification
DROP INDEX IF EXISTS idx_products_active;
DROP INDEX IF EXISTS idx_cash_flow_direction;
DROP INDEX IF EXISTS idx_anggota_nrp; -- redundant when nrp is UNIQUE
```

---

## Empirical Verification Protocol

Before marking any D1-related task complete, run and capture output for:

1. **Backend Type-Check**: `npm run typecheck:functions`
2. **Production Build**: `npm run build`
3. **Local Migration Check** (never `--remote` without explicit approval):
   `npx wrangler d1 migrations apply <database_name> --local`
4. **Static Audit Checks**:
   - Zero `INSERT OR REPLACE` in `functions/`
   - Zero `UPDATE`/`INSERT` in `/api/auth/heartbeat`, `/api/auth/me`, `_middleware.ts`
   - All bulk updates have dirty-check `WHERE` clauses
   - All dev/migration scripts target `--local`
