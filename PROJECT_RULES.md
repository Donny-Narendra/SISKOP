# PROJECT_RULES.md — GSD Canonical Rules

> **Single Source of Truth** for the Get Shit Done methodology.
> 
> Model-agnostic. All adapters and extensions reference this file.

---

## Core Protocol

**SPEC → PLAN → EXECUTE → VERIFY → COMMIT**

1. **SPEC**: Define requirements in `.gsd/SPEC.md` until status is `FINALIZED`
2. **PLAN**: Decompose into phases in `.gsd/ROADMAP.md`, then detailed plans
3. **EXECUTE**: Implement with atomic commits per task
4. **VERIFY**: Prove completion with empirical evidence
5. **COMMIT**: One task = one commit, message format: `type(scope): description`

**Planning Lock**: No implementation code until SPEC.md contains "Status: FINALIZED".

---

## Proof Requirements

Every change requires verification evidence:

| Change Type | Required Proof |
|-------------|----------------|
| API endpoint | curl/HTTP response |
| UI change | Screenshot |
| Build/compile | Command output |
| Test | Test runner output |
| Config | Verification command |

**Never accept**: "It looks correct", "This should work", "I've done similar before".

**Always require**: Captured output, screenshot, or test result.

---

## Search-First Discipline

**Before reading any file completely:**

1. **Search first** — Use grep, ripgrep, or IDE search to find relevant snippets
2. **Evaluate snippets** — Determine if full file read is justified
3. **Targeted reads** — Only read specific line ranges when needed

**Benefits:**
- Reduces context pollution
- Faster understanding of large codebases
- Prevents reading irrelevant code

**Anti-pattern**: Reading entire files "to understand the context" without searching first.

---

## Delegation

**Rule:** Orchestrator workflows delegate the work and keep the routing.

Where `invoke_subagent` exists (Antigravity 2.0+), heavy work runs in a subagent with its own
context. The orchestrator reads compact results only.

| Work | Subagent |
|------|----------|
| Plan execution | `gsd-executor` (one per PLAN.md) |
| Plan authoring | `gsd-planner` |
| Phase verification | `gsd-verifier` |
| Mapping and research | `gsd-researcher` |
| Bug diagnosis | `gsd-debugger` |

**Non-negotiable:**
- A subagent inherits **no** conversation history — put every needed fact in its prompt
- Pass **paths**, never file contents
- Never re-read an artifact a subagent already summarized just to confirm it
- Where subagents are unavailable, say so out loud and degrade to one plan per session —
  never claim delegation that did not happen

Full protocol: `.agents/skills/subagent-delegation/SKILL.md`

---

## Wave Execution

Plans are grouped into **waves** based on dependencies:

| Wave | Characteristic | Execution |
|------|----------------|-----------|
| 1 | Foundation tasks, no dependencies | Run in parallel |
| 2 | Depends on Wave 1 | Wait for Wave 1, then parallel |
| 3 | Depends on Wave 2 | Wait for Wave 2, then parallel |

**Parallelism is real only with subagents.** A wave with multiple plans runs one
`gsd-executor` per plan in `branch` workspace mode (isolated git worktrees), merged when the
wave closes. Without subagents, a "wave" degrades to sequential execution in one context —
plan it as such.

**Wave Completion Protocol:**
1. All tasks in wave verified
2. State snapshot created
3. Commit all wave work
4. Update STATE.md with position

---

## State Snapshots

At the end of each wave or significant work block, create a state snapshot:

```markdown
## Wave N Summary

**Objective:** {what this wave aimed to accomplish}

**Changes:**
- {change 1}
- {change 2}

**Files Touched:**
- {file1}
- {file2}

**Verification:**
- {command}: {result}

**Risks/Debt:**
- {any concerns}

**Next Wave TODO:**
- {item 1}
- {item 2}
```

---

## Model Independence

**Absolute Rule**: No rule, workflow, or skill may require a specific model provider.

**Allowed:**
- Optional adapters with provider-specific enhancements
- Capability-based recommendations (e.g., "use a reasoning model for planning")
- Examples mentioning specific models as illustrations

**Forbidden:**
- Hard dependencies on provider features
- Breaking behavior when a specific model is unavailable
- Duplicating canonical rules in adapters

**Adapter Pattern:**
```
adapters/
├── CLAUDE.md    # Optional Claude enhancements
├── GEMINI.md    # Optional Gemini enhancements
└── GPT_OSS.md   # Optional GPT/OSS enhancements
```

Each adapter must begin with:
> "Everything in this file is optional. For canonical rules, see PROJECT_RULES.md."

---

## Commit Conventions

**Format:**
```
type(scope): description
```

**Types:**
| Type | Usage |
|------|-------|
| `feat` | New feature |
| `fix` | Bug fix |
| `docs` | Documentation only |
| `refactor` | Code restructure (no behavior change) |
| `test` | Adding/updating tests |
| `chore` | Maintenance, dependencies |

**Rules:**
- One task = one commit
- Verify before commit
- Scope = phase number for phase work (e.g., `feat(phase-1): ...`)
- **Confirm the commit landed** with `git log -1 --oneline` before starting the next task
- **Never `--allow-empty`** — a task with no tracked change is not complete, and git does not
  track directories

---

## Shell Discipline

**Rule:** one command per invocation. Never chain with `&&` or `||`.

The host shell is not knowable from inside a workflow. Windows PowerShell 5.1 rejects both
operators with a parse error, so `git add X && git commit -m "..."` does not partially run —
it does not run at all, while looking like it did.

| Do | Don't |
|----|-------|
| `git add -A` then `git commit -m "..."` as two calls | `git add -A && git commit -m "..."` |
| Read each command's output before the next | Assume success from absence of a visible error |
| Provide both PowerShell and Bash forms in workflows | Ship a bash-only example as "the" command |

**Why it matters:** a command that never ran produces no error the agent recognises. Work is
reported as done, the worktree is discarded, and the change is gone.

---

## Repository Structure

```
PROJECT_RULES.md          # ← This file (canonical rules)
GSD-STYLE.md              # Style and conventions

.agent/
└── workflows/            # Slash commands (/plan, /execute, etc.)

.agents/
├── agents/               # Subagent definitions (invoked via invoke_subagent)
└── skills/               # Agent specializations (Agent Skills standard)

.gemini/                  # Gemini-specific configuration
.gsd/                     # Project state and artifacts
├── SPEC.md               # Requirements (must be FINALIZED)
├── ROADMAP.md            # Phases and progress
├── STATE.md              # Session memory
├── templates/            # Document templates
└── examples/             # Usage examples

adapters/                 # Optional model-specific enhancements
docs/                     # Operational documentation
scripts/                  # Utility scripts
```

---

## Context Management

**Context Quality Thresholds:**

| Usage | Quality |
|-------|---------|
| 0-30% | **PEAK** — Comprehensive, thorough work |
| 30-50% | **GOOD** — Solid, confident output |
| 50-70% | **DEGRADING** — Efficiency mode |
| 70%+ | **POOR** — Rushed, incomplete |

**Context Hygiene Rules:**
- Keep plans under 50% context usage
- Fresh context for each plan execution — enforced by one `gsd-executor` subagent per plan,
  not by hoping the orchestrator stays tidy
- After 3 debugging failures → state dump → fresh session
- STATE.md = memory across sessions

---

## Token Efficiency Rules

**Goal:** Minimize token consumption while maintaining output quality.

### Loading Rules

| Action | Rule |
|--------|------|
| Before reading file | Search first (grep, ripgrep) |
| File >200 lines | Use outline, not full file |
| File already understood | Reference summary, don't reload |
| >5 files needed | Stop, reconsider approach |

### Budget Thresholds

| Usage | Action Required |
|-------|-----------------|
| 0-50% | Proceed normally |
| 50-70% | Switch to outline mode, compress context |
| 70%+ | State dump required, recommend fresh session |

### Compression Protocol

After understanding a file:
1. Create summary in STATE.md or task notes
2. Reference summary instead of re-reading
3. Only reload specific sections if needed

### Per-Wave Efficiency

- Start each wave with minimal context
- Load files just-in-time (when task requires)
- Compress/summarize before moving to next wave
- Document token usage in state snapshots (optional)

**Anti-patterns:**
- Loading files "just in case"
- Re-reading files already understood
- Full file reads when snippets suffice
- Ignoring budget warnings

---

## Quick Reference

```
Before coding    → SPEC.md must be FINALIZED
Before file read → Search first, then targeted read
After each task  → Commit + update STATE.md
After each wave  → State snapshot
After 3 failures → State dump + fresh session
Before "Done"    → Empirical proof captured
```

---

## Cloudflare D1 & Edge Resource Efficiency Rules

Every backend endpoint (`functions/`), frontend data-fetching/polling layer (`src/`), and SQL migration (`migrations/`) MUST obey these 6 permanent Cloudflare D1 quota protection rules:

1. **Zero Periodic Writes**:
   - Session heartbeat and auth middleware endpoints (`/api/auth/heartbeat`, `/api/auth/me`, `_middleware.ts`) MUST be 100% read-only (`SELECT` only). Never execute `UPDATE` (e.g., `last_seen_at`, `last_heartbeat_at`) on polling or regular requests.
   - Session state writes (`active_session_id`, `last_login_at`, etc.) occur ONLY 1x on Login and 1x on Logout.
   - Frontend session polling MUST use an interval `>= 60_000` ms (`120_000` ms recommended), run ONLY when `document.visibilityState === 'visible'`, and enforce a route-change check cooldown `>= 15_000` ms.
2. **Dirty-Check Bulk Updates**:
   - Every bulk `UPDATE` (batch updater, import, sync, reconciliation) MUST include a `WHERE` clause comparing old vs new values (e.g., `WHERE id = ? AND COALESCE(col, '') != COALESCE(?, '')`) so unchanged rows incur zero D1 row writes.
3. **Atomic Batching & True Upserts**:
   - `INSERT OR REPLACE` is FORBIDDEN (causes delete + insert = 2x row writes and breaks foreign keys).
   - Always use `INSERT INTO ... ON CONFLICT(...) DO UPDATE SET ... WHERE <old IS NOT excluded>` so identical rows are skipped without writing.
   - Wrap multi-row mutations in `env.DB.batch([...])` via chunking (`<= 25–40` statements per batch, e.g., `executeChunkedBatch`) to stay safely within D1 bind/statement limits.
4. **Local-First Caching, Pagination, & Anti N+1**:
   - High-frequency lookup screens (POS/cashier, barcode scan, active catalog search) MUST load active items once into memory/`localStorage` (versioned key), filter/scan 100% locally (0 D1 queries per keystroke/scan), sync stock locally after checkout, and provide a manual Refresh button.
   - Admin data management tables MUST use server-side pagination (`LIMIT ? OFFSET ?` + lightweight `SELECT COUNT(*)`) and search input debounce `>= 400ms`.
   - Zero N+1 query loops (`for (...) { await env.DB.prepare(...) }`) in backend APIs; use single `JOIN` queries, SQL aggregations with date-range filters, or chunked `IN (...)` queries.
   - Deduplicate startup requests (e.g., read authenticated user from `AuthContext` instead of re-fetching `/api/auth/me` on mount).
5. **Index Discipline & Local Isolation**:
   - Index high-frequency date-range filter columns (`created_at`, `transaction_date`, `period_year, period_month`), foreign keys/reference IDs used in `JOIN`s, and unique lookup keys.
   - Avoid redundant indexes on `UNIQUE` columns (SQLite already creates an autoindex) and avoid low-cardinality 2–3 value indexes (`is_active`, `direction`, `source_type`) on high-write tables to prevent index write amplification.
   - Keep D1 binding names consistent (`DB` in `wrangler.toml`) and ALWAYS use `--local` for local dev and migration testing (`npx wrangler d1 migrations apply siskop-db --local`). Never run `--remote` without explicit user approval.
6. **Bulk Import Standard (`cloudflare-d1-bulk-import`):**
   - Every existing and future `.xlsx`/`.csv`/batch import feature MUST follow `.agents/skills/cloudflare-d1-bulk-import/SKILL.md` (Zero per-row `audit_logs`; zero `stock_movements` for Master Data imports; `ON CONFLICT(...) DO UPDATE ... WHERE ...`; client-side key deduplication + sequential 250–300 row chunking with progress bar; in-memory lookup deduplication + backend `env.DB.batch()` per 50–80 statements; row-level `analyzedRows[]` Pre-Import Mismatch Detection & 0-D1-query `Export Excel Bertanda (.xlsx)` via `exportMarkedImportAnalysisExcel`; and idempotent duplicate-reference protection via `<= 80` bind-param chunked `IN` check).

---

*GSD Methodology — Model-Agnostic Edition*
*Reference implementation for multi-LLM environments*
