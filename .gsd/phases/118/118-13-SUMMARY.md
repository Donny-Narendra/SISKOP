---
phase: 118
plan: 13
completed_at: 2026-12-14T11:24:30Z
---

# Summary: Adaptasi `backfill-three-engines.mjs` & Suite Uji Backend Mesin 3 (`engine3FlexibleCredits.test.ts`)

## Results
- 3/3 tasks completed atomically and committed to `main`.
- `node scripts/backfill-three-engines.mjs` (`--local` ONLY) passed with exit code `0` and **`Rp 0`** diff across Mesin 1, Mesin 2, Mesin 3 internal consistency (`BON_TOKO`, `DANA_TALANGAN`, `BAYAR_SENDIRI`, `SISA_KLIRING`), and Mesin 3 legacy parity.
- `npx vitest run functions/api/flexible-credits/engine3FlexibleCredits.test.ts functions/api/loans/engine1Loans.test.ts functions/api/reports/financial.test.ts functions/lib/fiscalMonthlySummary.test.ts`: **4 files, 30/30 tests passed**.
- `npx tsc -p functions/tsconfig.json --noEmit`: exited with code `0`.

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Adaptasi `scripts/backfill-three-engines.mjs` (`backfillFlexibleCredits` & `runReconciliationGate`) | `32deedd3` | ✅ |
| 2 | Buat suite Vitest komprehensif `functions/api/flexible-credits/engine3FlexibleCredits.test.ts` | `8335bb59` | ✅ |
| 3 | Perbarui tes backend terdampak (`engine1Loans.test.ts`, `financial.test.ts`, `fiscalMonthlySummary.test.ts`) | `5159219a` | ✅ |

## Deviations Applied
None — executed as planned.

## Files Changed
- `scripts/backfill-three-engines.mjs` — Memperbarui `backfillFlexibleCredits()` dengan pemeriksaan baris `ACTIVE` eksisting (`uq_flexible_credits_active`) dan skip baris yang sudah dimutasi pasca-cutover (`updated_at !== created_at`), menambahkan helper `buildFlexibleCreditPeriodSummaries()` untuk rekonstruksi kronologis `monthly_summary_json` & `yearly_summary_json` lintas periode, serta memperbarui `runReconciliationGate()` (`--local` only) dengan Gerbang Konsistensi Internal 4 tipe Mesin 3 (`BON_TOKO`, `DANA_TALANGAN`, `BAYAR_SENDIRI`, `SISA_KLIRING`) dan penyekopan parity legacy hanya ke baris pra-cutover yang belum termutasi pasca-cutover.
- `functions/api/flexible-credits/engine3FlexibleCredits.test.ts` — Suite integrasi D1 stateful baru (5 skenario) menggunakan `hashPassword` / `verifyPassword` PBKDF2-SHA256 nyata untuk menguji siklus & akumulasi `BAYAR_SENDIRI` + `Angsuran ke-n` + siklus baru ke-1, POS `BON_TOKO` + wajib manual `credit_due_date` (`400`) + `0` `cash_flow` bon + `0` bump `sync_versions('flexible_credits')` + guard overdue `409 OVERDUE_ADMIN_APPROVAL_REQUIRED` / `403` / `200` via `LOWER(email)` tanpa mengubah `active_session_id` + `KOMPENSASI_SHU`, `DANA_TALANGAN` + `cancel_installment` (single delete & batch consolidated decrement + pergeseran summary + penolakan `409` jika sudah ada siklus `ACTIVE` baru), guard `SISA_KLIRING` (`400`) & `BAYAR_SENDIRI` di `POST /api/loans` (`400`), `GET /api/audit-orphan/scan` (`0` false-positive), `0` query/write ke `audit_logs`, dan `0` penulisan ke tabel legacy.
- `functions/api/loans/engine1Loans.test.ts` — Memperbarui test paralel (`REGULER` + `PEMBIAYAAN_BARANG` + `BSSIPA`) agar memverifikasi penolakan `400 USE_FLEXIBLE_CREDITS_ENGINE` untuk `BAYAR_SENDIRI` pada `POST /api/loans`, menambahkan dukungan `flexible_credits` pada `createStatefulEngine1Db`, dan menambahkan `credit_due_date` pada payload uji `POST /api/pos/checkout` sambil mempertahankan penuh asersi `0` `audit_logs` dan `0` penulisan `loan_schedules`.
- `functions/api/reports/financial.test.ts` — Menambahkan `flexibleCredits` ke `createMockDb` (`FROM flexible_credits`) serta uji as-of `endDate` untuk keempat `credit_type` (`BON_TOKO`, `DANA_TALANGAN`, `BAYAR_SENDIRI`, `SISA_KLIRING`), deduplikasi terhadap tabel legacy, dan keseimbangan Neraca (`isBalanced: true`).
- `functions/lib/fiscalMonthlySummary.test.ts` — Menambahkan `flexibleCredits` ke `createMockDb` (`FROM flexible_credits`) serta uji `recalculateFiscalSummariesFrom` dan `analyzeFlexibleCreditsForPeriod` lintas bulan tanpa double-counting `sales` / `store_credit_payments`.

## Verification
- `node scripts/backfill-three-engines.mjs`: ✅ Exit 0 (`Mesin 1`, `Mesin 2:WAJIB`, `Mesin 3 INTERNAL` 4 tipe, `Mesin 3:BON_TOKO`, `Mesin 3:DANA_TALANGAN` semuanya `Diff: Rp 0`; `0 row writes ke audit_logs`)
- `npx vitest run functions/api/flexible-credits/engine3FlexibleCredits.test.ts`: ✅ 1 file, 5/5 tests passed
- `npx vitest run functions/api/flexible-credits/engine3FlexibleCredits.test.ts functions/api/loans/engine1Loans.test.ts functions/api/reports/financial.test.ts functions/lib/fiscalMonthlySummary.test.ts`: ✅ 4 files, 30/30 tests passed
- `npx tsc -p functions/tsconfig.json --noEmit`: ✅ Exit 0

## Deferred
None.
