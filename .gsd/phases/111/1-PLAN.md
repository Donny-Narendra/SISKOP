---
phase: 111
plan: 1
wave: 1
gap_closure: false
depends_on: []
files_modified:
  - migrations/0014_create_sync_versions.sql
  - functions/lib/syncVersion.ts
  - functions/lib/syncVersion.test.ts
  - functions/api/sync/versions.ts
  - functions/api/sync/versions.test.ts
autonomous: true
must_haves:
  truths:
    - "Table `sync_versions` exists in local D1 (`siskop-db --local`) with `table_name TEXT PRIMARY KEY`, `version INTEGER NOT NULL DEFAULT 1`, `updated_at TEXT NOT NULL DEFAULT (datetime('now'))`, zero extra secondary indexes, and initial rows `'anggota'`, `'deposit_types'`, `'loan_types'` seeded via `INSERT OR IGNORE`."
    - "`functions/lib/syncVersion.ts` exports `SyncMasterTable`, `ALLOWED_SYNC_TABLES`, `isAllowedSyncTable`, `parseSyncTablesParam`, `bumpSyncVersionStmt`, and safe `bumpSyncVersion`, using `INSERT INTO sync_versions ... ON CONFLICT(table_name) DO UPDATE SET version = sync_versions.version + 1, updated_at = datetime('now')` and zero `INSERT OR REPLACE`."
    - "`GET /api/sync/versions?tables=anggota,deposit_types,loan_types` executes strictly one read-only `SELECT` query, validates auth via `_middleware.ts` + defensive `context.data.user` check (401), rejects invalid explicit table filter (400), defaults missing whitelisted rows to `version: 0`, and returns `{ versions, updatedAt }` with `Cache-Control: no-store`."
  artifacts:
    - path: migrations/0014_create_sync_versions.sql
      provides: "DDL + initial seed for `sync_versions` table in Cloudflare D1"
    - path: functions/lib/syncVersion.ts
      provides: "Shared D1 sync version bump statement builder and safe non-throwing helper"
    - path: functions/lib/syncVersion.test.ts
      provides: "Unit tests for whitelist validation, upsert SQL syntax, and non-throwing error resilience"
    - path: functions/api/sync/versions.ts
      provides: "Read-only GET /api/sync/versions endpoint returning versions and updatedAt timestamps"
    - path: functions/api/sync/versions.test.ts
      provides: "Unit tests for auth guard, table parameter parsing, default 0 fallback, no-store header, and zero DB writes"
  key_links:
    - from: functions/api/sync/versions.ts
      to: sync_versions
      via: "Single read-only SELECT table_name, version, updated_at FROM sync_versions WHERE table_name IN (...)"
    - from: functions/lib/syncVersion.ts
      to: sync_versions
      via: "INSERT INTO sync_versions ... ON CONFLICT(table_name) DO UPDATE SET version = sync_versions.version + 1"
---

# Plan 111.1: Backend Foundation (`sync_versions` D1 Migration, Dirty-Flag Helper & Read-Only Endpoint)

<objective>
Create the Cloudflare D1 `sync_versions` table (`migrations/0014_create_sync_versions.sql` applied locally only), build the shared dirty-flag bump library (`functions/lib/syncVersion.ts`), and expose the read-only version-check endpoint (`GET /api/sync/versions` in `functions/api/sync/versions.ts`) with full unit tests.

Purpose: Establish the single-row-per-table dirty-flag version registry so frontend master pages can verify freshness with 1-3 D1 row reads instead of scanning hundreds or thousands of master rows on every page refresh.
Output: `migrations/0014_create_sync_versions.sql`, `functions/lib/syncVersion.ts`, `functions/lib/syncVersion.test.ts`, `functions/api/sync/versions.ts`, and `functions/api/sync/versions.test.ts`.
</objective>

<context>
Load for context:
- `.gsd/SPEC.md`
- `.gsd/phases/111/RESEARCH.md`
- `.agents/skills/cloudflare-d1-efficiency/SKILL.md`
- `functions/lib/auth.ts`
- `functions/lib/types.ts`
- `functions/api/_middleware.ts`
- `migrations/0012_fiscal_monthly_summaries.sql`
</context>

<tasks>

<task type="auto">
  <name>Create and locally apply D1 migration `0014_create_sync_versions.sql`</name>
  <files>
    migrations/0014_create_sync_versions.sql
  </files>
  <action>
    Create `migrations/0014_create_sync_versions.sql` defining the `sync_versions` table and seeding the 3 master table keys.

    Steps:
    1. Define `CREATE TABLE IF NOT EXISTS sync_versions`:
       - `table_name TEXT PRIMARY KEY`
       - `version INTEGER NOT NULL DEFAULT 1`
       - `updated_at TEXT NOT NULL DEFAULT (datetime('now'))`
    2. Seed the initial 3 rows with `INSERT OR IGNORE INTO sync_versions (table_name, version) VALUES ('anggota', 1), ('deposit_types', 1), ('loan_types', 1);`.
    3. Keep zero secondary `CREATE INDEX` statements because `table_name` is already `PRIMARY KEY`.
    4. Apply the migration strictly to the local D1 database via `npm run d1:migrate:local` (never `--remote`).

    AVOID: Using `INSERT OR REPLACE` in the migration seed because `INSERT OR REPLACE` deletes and re-inserts rows, resetting/bumping state unnecessarily on re-runs and violating `cloudflare-d1-efficiency`.
    AVOID: Running `wrangler d1 migrations apply ... --remote` — remote D1 migrations are only executed during explicit release deployment.
    USE: `INSERT OR IGNORE` for idempotent seeding and `npm run d1:migrate:local` for local verification.
  </action>
  <verify>
    npm run d1:migrate:local
    npx wrangler d1 execute siskop-db --local --command "SELECT table_name, version FROM sync_versions ORDER BY table_name;"
    npx wrangler d1 execute siskop-db --local --command "PRAGMA index_list('sync_versions');"
  </verify>
  <done>
    Local D1 migration `0014_create_sync_versions.sql` applies cleanly with exit code 0, `SELECT` returns `anggota`, `deposit_types`, `loan_types` with `version >= 1`, and `PRAGMA index_list('sync_versions')` shows only the primary key autoindex.
  </done>
</task>

<task type="auto">
  <name>Build `functions/lib/syncVersion.ts` helper and unit tests</name>
  <files>
    functions/lib/syncVersion.ts
    functions/lib/syncVersion.test.ts
  </files>
  <action>
    Create `functions/lib/syncVersion.ts` following `functions/lib/` conventions (`d1Helpers.ts`, `fiscalMonthlySummary.ts`) and add comprehensive unit tests in `functions/lib/syncVersion.test.ts`.

    Steps:
    1. Export `export type SyncMasterTable = 'anggota' | 'deposit_types' | 'loan_types';` and `export const ALLOWED_SYNC_TABLES: readonly SyncMasterTable[] = ['anggota', 'deposit_types', 'loan_types'] as const;`.
    2. Export `isAllowedSyncTable(value: string): value is SyncMasterTable` and `parseSyncTablesParam(rawParam: string | null): { tables: SyncMasterTable[]; hadExplicitInput: boolean }`:
       - When `rawParam` is `null` or `rawParam.trim() === ''`, return `{ tables: [...ALLOWED_SYNC_TABLES], hadExplicitInput: false }`.
       - Otherwise split by `,`, trim each entry, filter with `isAllowedSyncTable`, deduplicate preserving order, and return `{ tables, hadExplicitInput: true }`.
    3. Export `bumpSyncVersionStmt(db: D1Database, tableName: SyncMasterTable): D1PreparedStatement`:
       ```sql
       INSERT INTO sync_versions (table_name, version, updated_at)
       VALUES (?, 1, datetime('now'))
       ON CONFLICT(table_name) DO UPDATE SET
         version = sync_versions.version + 1,
         updated_at = datetime('now')
       ```
       bound with `(tableName)`.
    4. Export `async function bumpSyncVersion(db: D1Database, tableName: SyncMasterTable): Promise<void>`:
       - Wrap `await bumpSyncVersionStmt(db, tableName).run()` in `try { ... } catch (err) { console.warn('[syncVersion] Gagal memperbarui sync_versions untuk ' + tableName + ':', err); }` so a missing table in legacy test mocks or transient error never crashes a mutation handler.
    5. Create `functions/lib/syncVersion.test.ts` testing whitelist parsing, `ON CONFLICT(table_name) DO UPDATE` SQL (explicitly asserting `.not.toContain('INSERT OR REPLACE')`), `.run()` invocation, and non-throwing catch behavior when `.run()` rejects.

    AVOID: Using `INSERT OR REPLACE` or writing to `audit_logs` inside `syncVersion.ts`.
    USE: True upsert `ON CONFLICT(table_name) DO UPDATE SET version = sync_versions.version + 1` and `.prepare().bind().run()` so existing `.run()`-only mock DBs (such as `functions/api/loans/products.test.ts`) work seamlessly.
  </action>
  <verify>
    npx vitest run functions/lib/syncVersion.test.ts
    npm run typecheck:functions
  </verify>
  <done>
    `functions/lib/syncVersion.test.ts` passes 100%, exports match contract (`SyncMasterTable`, `bumpSyncVersionStmt`, `bumpSyncVersion`, `ALLOWED_SYNC_TABLES`, `isAllowedSyncTable`, `parseSyncTablesParam`), and `npm run typecheck:functions` exits 0.
  </done>
</task>

<task type="auto">
  <name>Implement read-only `GET /api/sync/versions` endpoint and unit tests</name>
  <files>
    functions/api/sync/versions.ts
    functions/api/sync/versions.test.ts
  </files>
  <action>
    Create `functions/api/sync/versions.ts` exposing `onRequestGet: AppPagesFunction` protected by `_middleware.ts` + defensive session check, returning `{ versions, updatedAt }` with `Cache-Control: no-store`.

    Steps:
    1. Import `jsonResponse` from `../../lib/auth`, `AppPagesFunction` from `../../lib/types`, and `parseSyncTablesParam` / `SyncMasterTable` from `../../lib/syncVersion`.
    2. Guard defensively at the top of `onRequestGet`:
       `if (!context.data.user) return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);`
    3. Parse `const url = new URL(context.request.url);` and `const { tables, hadExplicitInput } = parseSyncTablesParam(url.searchParams.get('tables'));`.
    4. If `hadExplicitInput && tables.length === 0`, return `jsonResponse({ error: 'Parameter tables tidak valid atau tidak diizinkan.' }, 400);`.
    5. Execute **strictly one** read-only `SELECT` query:
       `SELECT table_name, version, updated_at FROM sync_versions WHERE table_name IN (${placeholders})` bound with `...tables` using `.all<{ table_name: SyncMasterTable; version: number; updated_at: string }>()`.
    6. Initialize `versions: Record<string, number>` and `updatedAt: Record<string, string>` for every requested table in `tables` (`versions[t] = 0`, `updatedAt[t] = ''`), then populate from `res.results ?? []` (`Number(row.version ?? 0)` and `String(row.updated_at ?? '')`).
    7. Return `jsonResponse({ versions, updatedAt }, 200, { 'Cache-Control': 'no-store' })`.
    8. Create `functions/api/sync/versions.test.ts` covering:
       - 401 when `context.data.user` is absent
       - 400 when `?tables=users,loans` contains no whitelisted tables
       - 200 default (no `?tables=`) returns all 3 tables with `Cache-Control: no-store`
       - 200 subset (`?tables=deposit_types,loan_types,unknown_table`) queries only whitelisted tables and defaults missing DB rows to `version: 0` / `updatedAt: ''`
       - Zero write statements (`INSERT`/`UPDATE`/`DELETE`) executed during GET.

    AVOID: Performing any `INSERT`, `UPDATE`, or `INSERT OR IGNORE` auto-seeding inside `GET /api/sync/versions` — GET endpoints must remain 100% read-only.
    USE: Whitelisted `IN (...)` placeholders, `Cache-Control: no-store`, and `version: 0` fallback when a row is absent.
  </action>
  <verify>
    npx vitest run functions/api/sync/versions.test.ts
    npm run typecheck:functions
  </verify>
  <done>
    `functions/api/sync/versions.test.ts` passes all test cases, endpoint runs strictly 1 `SELECT` query with `Cache-Control: no-store`, and `npm run typecheck:functions` exits 0.
  </done>
</task>

</tasks>

<verification>
After all tasks, verify:
- [ ] `migrations/0014_create_sync_versions.sql` applied locally to `siskop-db --local` and contains 3 seeded rows (`anggota`, `deposit_types`, `loan_types`).
- [ ] `functions/lib/syncVersion.ts` uses `ON CONFLICT(table_name) DO UPDATE` with zero `INSERT OR REPLACE`.
- [ ] `functions/api/sync/versions.ts` is 100% read-only (`SELECT` only), rejects unauthenticated callers (401) and non-whitelisted tables (400), and sets `Cache-Control: no-store`.
- [ ] `npx vitest run functions/lib/syncVersion.test.ts functions/api/sync/versions.test.ts` and `npm run typecheck:functions` exit 0.
</verification>

<success_criteria>
- [ ] All 3 tasks verified passing
- [ ] Must-haves confirmed
- [ ] No regressions in tests
</success_criteria>
