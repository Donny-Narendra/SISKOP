---
phase: 111
plan: 3
wave: 2
gap_closure: false
depends_on: ["1"]
files_modified:
  - functions/api/deposits/types.ts
  - functions/api/deposit-types/bulk-import.ts
  - functions/api/deposits/import.ts
  - functions/api/loans/products.ts
  - functions/api/loan-types/bulk-import.ts
  - functions/api/members/migrate.ts
  - functions/api/loans/products.test.ts
  - functions/api/sync/mutationHooks.test.ts
autonomous: true
must_haves:
  truths:
    - "`deposits/types.ts` bumps `'deposit_types'` on POST (only new insert, not `alreadyExists: true`), PUT/PATCH, and DELETE (via `bumpSyncVersionStmt` inside the atomic `DB.batch`)."
    - "`deposit-types/bulk-import.ts` bumps `'deposit_types'` 1x after the chunk loop ONLY when `imported + updated > 0`; `deposits/import.ts` bumps `'deposit_types'` 1x ONLY when `seedTypeStatements` actually inserts `changes > 0`."
    - "`loans/products.ts` bumps `'loan_types'` on POST (only new insert), PUT/PATCH, and DELETE (both `softDeactivate` and hard delete via `bumpSyncVersion` `.run()`, keeping `functions/api/loans/products.test.ts` passing); `loan-types/bulk-import.ts` bumps `'loan_types'` 1x ONLY when `imported + updated > 0`."
    - "`members/migrate.ts` bumps `'anggota'` at most 1x when member upserts produce `changes > 0` (both fast path and full path), and bumps `'deposit_types'` / `'loan_types'` 1x each ONLY when auto-seed `INSERT OR IGNORE` actually inserts `changes > 0`, with zero `audit_logs` additions."
  artifacts:
    - path: functions/api/deposits/types.ts
      provides: "Dirty-flag bumps for `deposit_types` CRUD"
    - path: functions/api/deposit-types/bulk-import.ts
      provides: "Conditional single dirty-flag bump for `deposit_types` bulk import"
    - path: functions/api/deposits/import.ts
      provides: "Conditional single dirty-flag bump for auto-seeded `deposit_types`"
    - path: functions/api/loans/products.ts
      provides: "Dirty-flag bumps for `loan_types` CRUD and soft-deactivation"
    - path: functions/api/loan-types/bulk-import.ts
      provides: "Conditional single dirty-flag bump for `loan_types` bulk import"
    - path: functions/api/members/migrate.ts
      provides: "Conditional single dirty-flag bumps for `anggota`, `deposit_types`, and `loan_types` during Excel migration"
    - path: functions/api/loans/products.test.ts
      provides: "Updated regression tests asserting `sync_versions` bump on delete & soft-deactivate and no bump on 409 conflict"
    - path: functions/api/sync/mutationHooks.test.ts
      provides: "Unit tests covering bulk imports, deposit CRUD, and member migration conditional bumps"
  key_links:
    - from: functions/api/loans/products.ts
      to: functions/lib/syncVersion.ts
      via: "bumpSyncVersion(context.env.DB, 'loan_types') via .prepare().bind().run()"
    - from: functions/api/members/migrate.ts
      to: functions/lib/syncVersion.ts
      via: "Statement-index tracking on seedStatements and statements before bumping anggota/deposit_types/loan_types"
---

# Plan 111.3: Wire Dirty-Flag Version Hooks into `deposit_types`, `loan_types`, Bulk Imports & `members/migrate.ts`

<objective>
Wire `bumpSyncVersion` / `bumpSyncVersionStmt` into all backend mutation endpoints that write to `deposit_types` (`deposits/types.ts`, `deposit-types/bulk-import.ts`, `deposits/import.ts`), `loan_types` (`loans/products.ts`, `loan-types/bulk-import.ts`), and all three master tables in `members/migrate.ts`, keeping `functions/api/loans/products.test.ts` passing and ensuring bulk/seed paths bump at most once per request only when rows actually change.

Purpose: Guarantee complete backend dirty-flag coverage for all 3 master tables (`anggota`, `deposit_types`, `loan_types`) across both single-record CRUD and bulk Excel import/migration endpoints.
Output: Updated handlers in 6 endpoint files, updated `functions/api/loans/products.test.ts`, and new `functions/api/sync/mutationHooks.test.ts`.
</objective>

<context>
Load for context:
- `.gsd/phases/111/RESEARCH.md` (Sections 3A, 3B, 3C)
- `.agents/skills/cloudflare-d1-efficiency/SKILL.md`
- `functions/lib/syncVersion.ts`
- `functions/api/deposits/types.ts`
- `functions/api/deposit-types/bulk-import.ts`
- `functions/api/deposits/import.ts`
- `functions/api/loans/products.ts`
- `functions/api/loan-types/bulk-import.ts`
- `functions/api/members/migrate.ts`
- `functions/api/loans/products.test.ts`
</context>

<tasks>

<task type="auto">
  <name>Wire `'deposit_types'` dirty-flag bumps into `deposits/types.ts`, `deposit-types/bulk-import.ts`, and `deposits/import.ts`</name>
  <files>
    functions/api/deposits/types.ts
    functions/api/deposit-types/bulk-import.ts
    functions/api/deposits/import.ts
  </files>
  <action>
    Import `bumpSyncVersion` (and `bumpSyncVersionStmt` in `deposits/types.ts`) from `../../lib/syncVersion` and hook every `deposit_types` write.

    Steps:
    1. `functions/api/deposits/types.ts`:
       - `onRequestPost`: leave early return at line 81 (`alreadyExists: true`) untouched (no write -> no bump). Right after `INSERT INTO deposit_types ... .run()` at line 100, call `await bumpSyncVersion(context.env.DB, 'deposit_types');`.
       - `handleUpdateDepositType` (`PUT` / `PATCH`): right after `UPDATE deposit_types ... .run()` at line 178, call `await bumpSyncVersion(context.env.DB, 'deposit_types');`.
       - `onRequestDelete`: in `context.env.DB.batch([...])` (lines 259-264), append `bumpSyncVersionStmt(context.env.DB, 'deposit_types')` as the 3rd statement in the atomic batch.
    2. `functions/api/deposit-types/bulk-import.ts`:
       - After the chunked `for` loop (`lines 128-156`), check `if (imported + updated > 0)` and call `await bumpSyncVersion(context.env.DB, 'deposit_types');` once (skipping when `imported === 0 && updated === 0`).
    3. `functions/api/deposits/import.ts`:
       - Around lines 334-336, capture `const seedResults = await executeChunkedBatch(env.DB, seedTypeStatements, 60);`, sum `const seededCount = seedResults.reduce((sum, r) => sum + Number(r.meta?.changes ?? 0), 0);`, and ONLY if `seededCount > 0`, call `await bumpSyncVersion(env.DB, 'deposit_types');`.

    AVOID: Bumping `'deposit_types'` inside `deposit-types/bulk-import.ts` per chunk or when all rows were `UNCHANGED` (`skipped === total`).
    USE: Single conditional bump after the loop (`if (imported + updated > 0)`).
  </action>
  <verify>
    npm run typecheck:functions
  </verify>
  <done>
    All 3 `deposit_types` files compile under `npm run typecheck:functions` and bump `'deposit_types'` strictly once per effective mutation.
  </done>
</task>

<task type="auto">
  <name>Wire `'loan_types'` & migration dirty-flag bumps into `loans/products.ts`, `loan-types/bulk-import.ts`, and `members/migrate.ts`</name>
  <files>
    functions/api/loans/products.ts
    functions/api/loan-types/bulk-import.ts
    functions/api/members/migrate.ts
  </files>
  <action>
    Import `bumpSyncVersion` from `../../lib/syncVersion` into `loans/products.ts`, `loan-types/bulk-import.ts`, and `members/migrate.ts`.

    Steps:
    1. `functions/api/loans/products.ts`:
       - `onRequestPost`: leave duplicate early returns untouched (no write -> no bump). Right after `INSERT INTO loan_types ... .run()` at line 169, call `await bumpSyncVersion(context.env.DB, 'loan_types');`.
       - `handleUpdateLoanType` (`PUT` / `PATCH`): right after `UPDATE loan_types ... .run()` at line 300, call `await bumpSyncVersion(context.env.DB, 'loan_types');`.
       - `onRequestDelete`: right after `UPDATE loan_types SET is_active = 0 ... .run()` (`softDeactivate` branch at line 388) AND right after `DELETE FROM loan_types WHERE id = ?` `.run()` (hard delete branch at line 396), call `await bumpSyncVersion(context.env.DB, 'loan_types');`. IMPORTANT: Use `bumpSyncVersion` (`.prepare().bind().run()`), NOT `.batch()`, because `functions/api/loans/products.test.ts` mocks `.prepare().bind().first()` and `.run()` without `.batch()`.
    2. `functions/api/loan-types/bulk-import.ts`:
       - After the chunked `for` loop (`lines 149-177`), check `if (imported + updated > 0)` and call `await bumpSyncVersion(context.env.DB, 'loan_types');` once.
    3. `functions/api/members/migrate.ts`:
       - Fast path (lines 365-368): capture `const fastResults = await executeChunkedBatch(context.env.DB, fastStatements, 60);`, compute `const memberChanges = fastResults.reduce((sum, r) => sum + Number(r.meta?.changes ?? 0), 0);`, and ONLY if `memberChanges > 0`, call `await bumpSyncVersion(context.env.DB, 'anggota');`. Preserve zero `audit_logs` writes.
       - Full path seed statements (lines 442-486): track `depositSeedIndices: number[]` when pushing `INSERT OR IGNORE INTO deposit_types` and `loanSeedIndex: number | null` when pushing `INSERT OR IGNORE INTO loan_types` into `seedStatements`. Capture `const seedResults = await executeChunkedBatch(context.env.DB, seedStatements, 60);`. Check if `depositSeedIndices.some((idx) => Number(seedResults[idx]?.meta?.changes ?? 0) > 0)` -> `await bumpSyncVersion(context.env.DB, 'deposit_types');`; and if `loanSeedIndex !== null && Number(seedResults[loanSeedIndex]?.meta?.changes ?? 0) > 0` -> `await bumpSyncVersion(context.env.DB, 'loan_types');`.
       - Full path member upserts (lines 550-568, 865-874): push index (`memberStmtIndices.push(statements.length)`) before pushing `memberUpsertSql`, capture `const fullResults = await executeChunkedBatch(context.env.DB, statements, 60);`, and ONLY if `memberStmtIndices.some((idx) => Number(fullResults[idx]?.meta?.changes ?? 0) > 0)`, call `await bumpSyncVersion(context.env.DB, 'anggota');` once!

    AVOID: Calling `.batch()` inside `loans/products.ts` `onRequestDelete` because `products.test.ts` mock DB does not implement `db.batch()`.
    USE: `bumpSyncVersion` via `.run()` in `loans/products.ts` and index tracking on `executeChunkedBatch` results in `members/migrate.ts`.
  </action>
  <verify>
    npx vitest run functions/api/loans/products.test.ts
    npm run typecheck:functions
  </verify>
  <done>
    All existing tests in `functions/api/loans/products.test.ts` pass immediately and `npm run typecheck:functions` exits 0.
  </done>
</task>

<task type="auto">
  <name>Extend `products.test.ts` and add `mutationHooks.test.ts` to verify all product & migration bumps</name>
  <files>
    functions/api/loans/products.test.ts
    functions/api/sync/mutationHooks.test.ts
  </files>
  <action>
    Extend `functions/api/loans/products.test.ts` and create `functions/api/sync/mutationHooks.test.ts` to empirically verify all conditional version bumps.

    Steps:
    1. In `functions/api/loans/products.test.ts`:
       - Verify in existing/new assertions that hard delete (`usageCount: 0`) and soft-deactivate (`?soft=true`) execute an `INSERT INTO sync_versions` statement bound with `['loan_types']`, while 409 conflict (`usageCount: 3`, no `?soft=true`) does NOT execute any `sync_versions` write.
    2. Create `functions/api/sync/mutationHooks.test.ts`:
       - Test `functions/api/deposit-types/bulk-import.ts`: 0-change skipped batch -> 0 `sync_versions` bumps; batch with `imported + updated > 0` -> exactly 1 `sync_versions` bump for `'deposit_types'`.
       - Test `functions/api/loan-types/bulk-import.ts`: 0-change skipped batch -> 0 `sync_versions` bumps; batch with `imported + updated > 0` -> exactly 1 `sync_versions` bump for `'loan_types'`.
       - Test `functions/api/deposits/types.ts`: POST `alreadyExists: true` -> 0 bumps; POST insert -> 1 `'deposit_types'` bump; DELETE -> atomic batch includes `sync_versions` statement for `'deposit_types'`.
       - Test `functions/api/members/migrate.ts`: fast-path unchanged (`changes: 0`) -> 0 bumps; fast-path updated (`changes: 1`) -> 1 `'anggota'` bump and 0 `'deposit_types'`/`'loan_types'` bumps; full-path with newly seeded types (`changes: 1` on seed) -> 1 bump per newly seeded table.
    3. Run all backend tests (`npx vitest run functions/`).

    AVOID: Removing or relaxing any existing test case in `functions/api/loans/products.test.ts`.
    USE: Additive assertions checking `executedSql` for `'sync_versions'` and `'loan_types'`.
  </action>
  <verify>
    npx vitest run functions/api/loans/products.test.ts functions/api/sync/mutationHooks.test.ts
    npx vitest run functions/
    npm run typecheck:functions
  </verify>
  <done>
    All tests under `functions/` pass (`exit 0`) and `npm run typecheck:functions` passes with 0 errors.
  </done>
</task>

</tasks>

<verification>
After all tasks, verify:
- [ ] All 4 `deposit_types` writers (`deposits/types.ts`, `deposit-types/bulk-import.ts`, `deposits/import.ts`, `members/migrate.ts`) bump `'deposit_types'` conditionally once per effective mutation.
- [ ] All 3 `loan_types` writers (`loans/products.ts`, `loan-types/bulk-import.ts`, `members/migrate.ts`) bump `'loan_types'` conditionally once per effective mutation.
- [ ] `functions/api/loans/products.test.ts`, `functions/api/sync/mutationHooks.test.ts`, and `npx vitest run functions/` pass cleanly.
</verification>

<success_criteria>
- [ ] All 3 tasks verified passing
- [ ] Must-haves confirmed
- [ ] No regressions in tests
</success_criteria>
