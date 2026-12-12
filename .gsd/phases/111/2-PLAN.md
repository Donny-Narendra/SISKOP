---
phase: 111
plan: 2
wave: 2
gap_closure: false
depends_on: ["1"]
files_modified:
  - functions/api/members/index.ts
  - functions/api/members/[id].ts
  - functions/api/members/batch.ts
  - functions/api/settlements/process.ts
  - functions/api/loans/repayments.ts
  - functions/api/system/reset.ts
  - functions/api/members/syncHooks.test.ts
autonomous: true
must_haves:
  truths:
    - "Every `anggota` write path in `members/index.ts` (POST), `members/[id].ts` (PUT/PATCH with `setClauses.length > 0`, DELETE), and `members/batch.ts` (`update_satker`, `update_salary`, `import_members`) calls `bumpSyncVersion(env.DB, 'anggota')` at most once per request and ONLY when `changes > 0` for batch/bulk actions."
    - "`settlements/process.ts` (`debtor_transition`, `instant_payoff`/`surplus_payout`) bumps `'anggota'` once after confirming `changes === 1` on `UPDATE anggota`."
    - "`loans/repayments.ts` tracks `appendResignCheckStatement` indices across all 4 repayment modes and bumps `'anggota'` ONLY when `results[idx]?.meta?.changes > 0` (`PENDING_RESIGNED` -> `READY_TO_RESIGN`), emitting zero extra writes on normal repayments for `ACTIVE` members."
    - "`system/reset.ts` bumps `'anggota'` once on `reset_transactional` ONLY when `restoredMembersCount > 0`, and once on `reset_all_members` when `membersDeleted > 0`."
  artifacts:
    - path: functions/api/members/index.ts
      provides: "Dirty-flag bump for `anggota` on member creation"
    - path: functions/api/members/[id].ts
      provides: "Dirty-flag bump for `anggota` on member update and deletion"
    - path: functions/api/members/batch.ts
      provides: "Conditional single dirty-flag bump per batch when `changes > 0` with zero `audit_logs` writes"
    - path: functions/api/settlements/process.ts
      provides: "Dirty-flag bump for `anggota` on resignation clearance and debtor transition"
    - path: functions/api/loans/repayments.ts
      provides: "Conditional dirty-flag bump for `anggota` only when `PENDING_RESIGNED -> READY_TO_RESIGN` actually modified a row"
    - path: functions/api/system/reset.ts
      provides: "Conditional dirty-flag bump for `anggota` on transactional and member resets"
    - path: functions/api/members/syncHooks.test.ts
      provides: "Unit tests verifying conditional single bump and 0-change no-bump behavior"
  key_links:
    - from: functions/api/members/batch.ts
      to: functions/lib/syncVersion.ts
      via: "bumpSyncVersion(env.DB, 'anggota') guarded by totalChanges > 0"
    - from: functions/api/loans/repayments.ts
      to: functions/lib/syncVersion.ts
      via: "bumpSyncVersion(env.DB, 'anggota') guarded by resignCheckStatement meta.changes > 0"
---

# Plan 111.2: Wire Dirty-Flag Version Hooks into `anggota` Writers (Members, Settlements, Repayments & System Reset)

<objective>
Wire `bumpSyncVersion(db, 'anggota')` into all backend mutation endpoints that write to `anggota` across member CRUD, bulk batch actions, resignation settlements, loan completion status transitions, and system resets — strictly bumping once per request and only when rows actually changed, with zero extra `audit_logs` writes.

Purpose: Ensure any mutation to `anggota` invalidates browser IndexedDB caches immediately via `sync_versions`, while no-op bulk imports or normal loan repayments incur zero extra D1 row writes.
Output: Updated handlers in 6 endpoint files (`members/index.ts`, `members/[id].ts`, `members/batch.ts`, `settlements/process.ts`, `loans/repayments.ts`, `system/reset.ts`) plus unit test suite `functions/api/members/syncHooks.test.ts`.
</objective>

<context>
Load for context:
- `.gsd/phases/111/RESEARCH.md` (Section 3A)
- `.agents/skills/cloudflare-d1-efficiency/SKILL.md`
- `functions/lib/syncVersion.ts`
- `functions/api/members/index.ts`
- `functions/api/members/[id].ts`
- `functions/api/members/batch.ts`
- `functions/api/settlements/process.ts`
- `functions/api/loans/repayments.ts`
- `functions/api/system/reset.ts`
</context>

<tasks>

<task type="auto">
  <name>Wire `'anggota'` dirty-flag bumps into `members/index.ts`, `members/[id].ts`, and `members/batch.ts`</name>
  <files>
    functions/api/members/index.ts
    functions/api/members/[id].ts
    functions/api/members/batch.ts
  </files>
  <action>
    Import `bumpSyncVersion` from `../../lib/syncVersion` in each of the 3 member endpoints and call it conditionally after mutations succeed.

    Steps:
    1. `functions/api/members/index.ts` (`onRequestPost`):
       - After the `INSERT INTO anggota (...)` `.run()` succeeds (line 257), call `await bumpSyncVersion(env.DB, 'anggota');` before returning `201`.
    2. `functions/api/members/[id].ts`:
       - In `handleUpdateMember` (`PUT` / `PATCH`): keep the existing early return at line 229 when `setClauses.length === 0` (no bump on no-op). After `UPDATE anggota SET ... WHERE id = ?` `.run()` at line 238, call `await bumpSyncVersion(context.env.DB, 'anggota');`.
       - In `onRequestDelete`: after `DELETE FROM anggota WHERE id = ?` `.run()` at line 287, call `await bumpSyncVersion(context.env.DB, 'anggota');`.
    3. `functions/api/members/batch.ts`:
       - `action === 'update_satker'` (lines 74-77): after `updatedCount` is summed from `results`, if `updatedCount > 0`, call `await bumpSyncVersion(env.DB, 'anggota');`.
       - `action === 'update_salary'` (lines 212-215): after `updatedCount` is summed from `results`, if `updatedCount > 0`, call `await bumpSyncVersion(env.DB, 'anggota');`.
       - `action === 'import_members'` (lines 479-483): capture `const results = await executeChunkedBatch(env.DB, statements, 60);`, compute `const totalChanges = results.reduce((sum, r) => sum + Number(r.meta?.changes ?? 0), 0);`, and ONLY if `totalChanges > 0`, call `await bumpSyncVersion(env.DB, 'anggota');` once (outside any row loop).
       - Leave `action === 'update_lebaran_rate'` untouched (it does not write to `anggota`).

    AVOID: Calling `bumpSyncVersion` inside a per-row loop or writing to `audit_logs` in `members/batch.ts`.
    AVOID: Bumping `'anggota'` when `totalChanges === 0` or `updatedCount === 0` — unchanged rows already skipped by dirty-check `WHERE` must not trigger a version bump.
    USE: A single `if (totalChanges > 0) await bumpSyncVersion(env.DB, 'anggota');` after `executeChunkedBatch`.
  </action>
  <verify>
    npm run typecheck:functions
  </verify>
  <done>
    `members/index.ts`, `members/[id].ts`, and `members/batch.ts` type-check cleanly and bump `'anggota'` once per effective write with 0 bumps on unchanged/no-op batches and 0 `audit_logs` additions.
  </done>
</task>

<task type="auto">
  <name>Wire conditional `'anggota'` dirty-flag bumps into `settlements/process.ts`, `loans/repayments.ts`, and `system/reset.ts`</name>
  <files>
    functions/api/settlements/process.ts
    functions/api/loans/repayments.ts
    functions/api/system/reset.ts
  </files>
  <action>
    Import `bumpSyncVersion` from `../../lib/syncVersion` into `settlements/process.ts`, `loans/repayments.ts`, and `system/reset.ts`, guarding every bump strictly by actual `anggota` row changes.

    Steps:
    1. `functions/api/settlements/process.ts`:
       - `mode === 'debtor_transition'`: right after confirming `Number(batchRes[0]?.meta?.changes ?? 0) === 1` (line 360-365), call `await bumpSyncVersion(env.DB, 'anggota');`.
       - `mode === 'instant_payoff'` / `'surplus_payout'`: right after confirming `Number(batchResults[0]?.meta?.changes ?? 0) === 1` (line 574-582), call `await bumpSyncVersion(env.DB, 'anggota');`.
    2. `functions/api/loans/repayments.ts`:
       - Update `appendResignCheckStatement` (lines 176-207) to return `Promise<number | null>`: when `!otherRunning`, push the `UPDATE anggota SET membership_status = 'READY_TO_RESIGN' ... WHERE id = ? AND membership_status = 'PENDING_RESIGNED'` statement and return `statements.length - 1`; otherwise return `null`.
       - Update all 4 call sites (`lines 607, 859, 1142, 1392`) to collect the returned statement index (`resignStmtIndices: number[]` in the Mode 1 loop; single `resignIdx` in Modes 2, 3, and 4), capture `const batchResults = await executeChunkedBatch(env.DB, statements, 40);`, and check if any tracked index has `Number(batchResults[idx]?.meta?.changes ?? 0) > 0`. Only when `true`, call `await bumpSyncVersion(env.DB, 'anggota');` once!
    3. `functions/api/system/reset.ts`:
       - `action === 'reset_transactional'`: after `restoredMembersCount` is computed (lines 203-206), ONLY if `restoredMembersCount > 0`, call `await bumpSyncVersion(context.env.DB, 'anggota');`.
       - `action === 'reset_all_members'`: capture `let anggotaDeleteIndex = -1;` inside the `ALL_MEMBERS_TABLES_DELETE_ORDER` loop when `table === 'anggota'`, compute `const membersDeleted = anggotaDeleteIndex >= 0 ? Number(batchResults[anggotaDeleteIndex]?.meta?.changes ?? 0) : 0;`, and if `membersDeleted > 0`, call `await bumpSyncVersion(context.env.DB, 'anggota');`.

    AVOID: Unconditionally bumping `'anggota'` on every loan repayment — 99% of repayments are for `ACTIVE` members where `UPDATE anggota ... WHERE membership_status = 'PENDING_RESIGNED'` matches 0 rows (`changes === 0`).
    USE: Statement index tracking on `batchResults[idx]?.meta?.changes > 0` so `'anggota'` version bumps ONLY when a member's `membership_status` actually changed.
  </action>
  <verify>
    npm run typecheck:functions
  </verify>
  <done>
    `settlements/process.ts`, `loans/repayments.ts`, and `system/reset.ts` compile cleanly under `npm run typecheck:functions` and emit `'anggota'` version bumps strictly when `anggota` rows actually change.
  </done>
</task>

<task type="auto">
  <name>Add unit tests verifying conditional `'anggota'` sync hooks and run backend checks</name>
  <files>
    functions/api/members/syncHooks.test.ts
  </files>
  <action>
    Create `functions/api/members/syncHooks.test.ts` using mock D1 databases (matching `functions/api/loans/products.test.ts` style) to test all conditional sync bump guarantees across the modified endpoints.

    Steps:
    1. Test `functions/api/members/batch.ts`:
       - `update_satker` with `changes: 0` on all statements -> 0 queries containing `sync_versions`.
       - `update_satker` with 2 rows changed (`changes: 1` each) -> exactly 1 `sync_versions` bump for `'anggota'`, 0 `audit_logs` inserts.
       - `import_members` with `changes: 0` (dirty-check skipped all rows) -> 0 `sync_versions` bumps; with `changes: 1` -> exactly 1 `sync_versions` bump for `'anggota'`, 0 `audit_logs` inserts.
    2. Test `functions/api/loans/repayments.ts`:
       - Repayment (`pay` single schedule or FIFO) where `UPDATE anggota ... PENDING_RESIGNED` executes with `meta.changes: 0` -> 0 `sync_versions` bumps.
       - Repayment where `UPDATE anggota ... PENDING_RESIGNED` executes with `meta.changes: 1` -> exactly 1 `sync_versions` bump for `'anggota'`.
    3. Test `functions/api/system/reset.ts`:
       - `reset_transactional` with `restoredMembersCount === 0` -> 0 `sync_versions` bumps.
       - `reset_transactional` with `restoredMembersCount === 2` -> exactly 1 `sync_versions` bump for `'anggota'`.
    4. Run targeted vitest + full `functions/` vitest + `npm run typecheck:functions`.

    AVOID: Sharing mock helpers across unrelated test files.
    USE: Self-contained local `makeMockDb` in `functions/api/members/syncHooks.test.ts`.
  </action>
  <verify>
    npx vitest run functions/api/members/syncHooks.test.ts
    npm run typecheck:functions
  </verify>
  <done>
    All tests in `functions/api/members/syncHooks.test.ts` pass and `npm run typecheck:functions` exits 0.
  </done>
</task>

</tasks>

<verification>
After all tasks, verify:
- [ ] All 6 `anggota` writer files (`members/index.ts`, `members/[id].ts`, `members/batch.ts`, `settlements/process.ts`, `loans/repayments.ts`, `system/reset.ts`) import and call `bumpSyncVersion(..., 'anggota')` conditionally when rows change.
- [ ] Zero new `audit_logs` writes added in any bulk/batch endpoint.
- [ ] `functions/api/members/syncHooks.test.ts` and `npm run typecheck:functions` exit 0.
</verification>

<success_criteria>
- [ ] All 3 tasks verified passing
- [ ] Must-haves confirmed
- [ ] No regressions in tests
</success_criteria>
