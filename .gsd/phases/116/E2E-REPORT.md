---
phase: 116
plan: 11
completed_at: 2026-12-13T22:20:18Z
target_db: siskop-db --local (NEVER --remote)
server: npx wrangler pages dev dist --local --port 8788
status: PASS (4/4 Scenarios)
---

# Phase 116 — Empirical Local D1 E2E Verification Report

## Environment & Baseline Snapshot (`siskop-db --local`)
- **Runtime**: `npx wrangler pages dev dist --local --port 8788` (Wrangler `4.171.0`, local D1 binding `env.DB -> siskop-db`)
- **Authentication**: Real HTTP session via `POST /api/auth/login` using temporary synthetic admin (`e2e-admin-116@local.test`), verified through `_middleware.ts` JWT + cookie verification.
- **Baseline Row Counts (Before E2E)**:
  - `audit_logs`: `0`
  - `deposit_transactions`: `2`
  - `sync_versions('member_deposits').version`: `1`
  - `cash_flow`: `3`
  - `sales`: `2233`
  - `member_deposits`: `1`
  - `anggota`: `894`
  - `products`: `1360`
  - `users`: `2`
  - `lebaran_disbursement_cycles`: `0`

---

## Deviation Caught & Fixed During Empirical E2E (`[Rule 1 - Bug]`)
- **Discovery**: Initial E2E run (`task-76` / `task-101`) caught an HTTP `500` on `POST /api/deposits/lebaran-payout` (`action: 'execute'`) against real local D1 SQLite when creating a new `lebaran_disbursement_cycles` row (`isNewCycle === true`).
- **Root Cause**: `functions/api/deposits/lebaran-payout.ts` executed `INSERT INTO lebaran_disbursement_items` inside `memberStatements` before `INSERT INTO lebaran_disbursement_cycles` in `finalStatements`, violating the SQLite foreign key `lebaran_disbursement_items.cycle_id REFERENCES lebaran_disbursement_cycles(id) ON DELETE CASCADE` (which was unflagged by the in-memory Vitest mock).
- **Fix Applied**:
  1. `functions/api/deposits/lebaran-payout.ts`: Computed cycle metadata before `memberStatements` and prepended `INSERT INTO lebaran_disbursement_cycles` at the head of `memberStatements` (`memberStatements.unshift(insertCycleStmt)`) whenever `isNewCycle === true`, keeping `UPDATE lebaran_disbursement_cycles` in `finalStatements` only when `!isNewCycle`.
  2. `functions/api/deposits/engine2Deposits.test.ts`: Added foreign key existence validation on `INSERT INTO lebaran_disbursement_items` in `createStatefulEngine2Db` (`7/7` tests passed in `npx vitest run functions/api/deposits/engine2Deposits.test.ts`).

---

## Empirical Scenario Results (`task-118`)

### Scenario 1 — Batch Deposit (`WAJIB`) + Cancel Pembayaran
- **Status**: `PASS`
- **Batch Deposit (`POST /api/deposits/batch`)**:
  - `batch_ref`: `E2E-BATCH-116`, `period`: `2026-12`, 2 synthetic members × `Rp 200.000`
  - HTTP Response: `201 Created` (`totalAmount: 400000`)
  - `member_deposits.monthly_summary_json['2026-12']`: `in: 200000, paid: true` and `balance: 200000` on both accounts
  - `cash_flow` rows for `reference_id = 'E2E-BATCH-116'`: **`1` consolidated row** (`direction: 'in'`, `amount: 400000`)
  - `sync_versions('member_deposits')`: `1` → **`2`** (+1)
- **Cancel Pembayaran (`POST /api/deposits/batch`, `action: 'cancel_pembayaran'`)**:
  - HTTP Response: `200 OK` (`cancelledCount: 2`, `reversedAmount: 400000`)
  - `member_deposits` post-cancel: `balance: 0` on both members, `monthly_summary_json['2026-12']` reversed (`in: 0, paid: false`)
  - `cash_flow` rows for `reference_id = 'E2E-BATCH-116'`: **`0`** (consolidated row deleted)
  - `sync_versions('member_deposits')`: `2` → **`3`** (+1)

### Scenario 2 — `BELANJA` Cash Withdrawal Block + POS `BELANJA` (0 `cash_flow` & Unchanged `sync_versions`) + Over-Balance `409`
- **Status**: `PASS`
- **Cash Withdrawal Block (`POST /api/deposits/transactions`, `transaction_type: 'withdrawal'` on `BELANJA`)**:
  - HTTP Response: **`400 Bad Request`**
  - Message: `"Simpanan Belanja (Simpanan Belanja Bulanan) hanya dapat digunakan untuk belanja di Kasir POS (dilarang tarik tunai reguler)."`
- **Over-Balance Guard (`POST /api/pos/checkout`, `paid_deposit: 150000` vs balance `100000`)**:
  - HTTP Response: **`409 Conflict`**
  - Message: `"Saldo Simpanan Belanja tidak mencukupi. Saldo tersedia: Rp 100.000, dibutuhkan: Rp 150.000."`
- **POS `BELANJA` Checkout (`POST /api/pos/checkout`, `paid_deposit: 100000`, `paid_cash: 0`)**:
  - HTTP Response: **`201 Created`** (`sale_number: "POS2612-0002"`)
  - `member_deposits.balance`: `100000` → **`0`**
  - `member_deposits.monthly_summary_json['2026-12']`: `{"in": 100000, "out": 100000, "end_bal": 0, "paid": true, "refs": ["E2E-SEED-BELANJA-116", "POS2612-0002"]}` (`paid: true` preserved!)
  - `cash_flow` delta: **`0`** (0 `cash_flow` rows written for `paid_deposit`)
  - `sync_versions('member_deposits')`: **`4` → `4`** (unchanged!)

### Scenario 3 — `LEBARAN` 100% Mass Payout + Cancel Pencairan
- **Status**: `PASS`
- **Mass Payout (`POST /api/deposits/lebaran-payout`, `payout_ref: 'E2E-LBR-116'`)**:
  - Seeded `LEBARAN` balances: `e2e-mem-116-a = 150000`, `e2e-mem-116-b = 250000`
  - HTTP Response: **`200 OK`** (`cycleId: d0efab7b-48fa-4349-9c1f-29ab5d0127ce`, `payoutRef: "E2E-LBR-116"`, `totalMembers: 2`, `totalAmount: 400000`)
  - Post-execute `member_deposits.balance`: **`0`** on both members (100% disbursed)
  - `cash_flow` rows for `reference_id = 'E2E-LBR-116'`: **`1` consolidated row** (`direction: 'out'`, `amount: 400000`)
  - `sync_versions('member_deposits')`: `5` → **`6`** (+1)
- **Cancel Pencairan (`POST /api/deposits/lebaran-payout`, `action: 'cancel_pencairan'`)**:
  - HTTP Response: **`200 OK`** (`cancelledMembers: 2`, `restoredAmount: 400000`, `cycleStatus: "REJECTED"`)
  - Post-cancel `member_deposits.balance`: restored exactly (`e2e-mem-116-a = 150000`, `e2e-mem-116-b = 250000`)
  - `cash_flow` rows for `reference_id = 'E2E-LBR-116'`: **`0`** (consolidated row deleted)
  - `sync_versions('member_deposits')`: `6` → **`7`** (+1)

### Scenario 4 — Zero `audit_logs` & Zero `deposit_transactions` Writes
- **Status**: `PASS`
- `audit_logs`: `0` before → `0` after (**delta = `0`**)
- `deposit_transactions`: `2` before → `2` after (**delta = `0`**)

---

## Local D1 Cleanup & Rp 0 Reconciliation Verification
- Synthetic E2E fixtures (`users`, `anggota`, `products`, `member_deposits`, `sales`, `sale_items`, `stock_movements`, `cash_flow`, `lebaran_disbursement_cycles`, `lebaran_disbursement_items`) were completely deleted and `sync_versions`, `dashboard_metrics`, and `fiscal_monthly_summaries` restored to baseline:
  - `audit_logs`: `0` | `deposit_transactions`: `2` | `sync_versions('member_deposits')`: `1` | `cash_flow`: `3` | `sales`: `2233` | `member_deposits`: `1` | `anggota`: `894` | `products`: `1360` | `users`: `2` | `lebaran_disbursement_cycles`: `0`.
- `node scripts/backfill-three-engines.mjs` (`--local` only, `task-122`) exited `0`:
  - `Mesin 1 (loans.remaining_principal)`: Legacy `Rp 0` | New `Rp 0` | Diff **`Rp 0`**
  - `Mesin 2 (member_deposits:WAJIB)`: Legacy `Rp 150.000` | New `Rp 150.000` | Diff **`Rp 0`**
  - `Mesin 3 (flexible_credits:BON_TOKO)`: Legacy `Rp 0` | New `Rp 0` | Diff **`Rp 0`**
  - `Mesin 3 (flexible_credits:DANA_TALANGAN)`: Legacy `Rp 0` | New `Rp 0` | Diff **`Rp 0`**
