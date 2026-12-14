---
phase: 118
plan: 8
completed_at: 2026-12-14T03:40:00Z
---

# Summary: Cutover Frontend Services Part 1 (`posCredit`, `posCheckout`, `storeCreditLedger`, `failedDebit`)

## Results
- 3/3 tasks completed atomically and committed to `main`.
- Frontend TypeScript check (`npx tsc --noEmit`) and backend TypeScript check (`npx tsc -p functions/tsconfig.json --noEmit`) both exited with code `0`.
- Related engine, cache, helper, and UI component Vitest suites (`9` test files, `100` tests) passed `100/100`.

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Perbarui `posCreditService.ts` & `posCheckoutService.ts` untuk `BON_TOKO` Mesin 3 & patch cache in-place | `f86b917b` | ✅ |
| 2 | Cutover `src/services/storeCreditLedgerService.ts` ke `flexible_credits` (`BON_TOKO`) | `c1de895a` | ✅ |
| 3 | Cutover `src/services/failedDebitService.ts` ke `flexible_credits` (`DANA_TALANGAN`) | `bfe88968` | ✅ |

## Deviations Applied
None — executed as planned within the 4 scoped service files (`src/services/posCreditService.ts`, `src/services/posCheckoutService.ts`, `src/services/storeCreditLedgerService.ts`, `src/services/failedDebitService.ts`).

## Files Changed
- `src/services/posCreditService.ts` — Memperluas `MemberFinancials` dengan `bonBerjalan`, `bonDueDate`, `isBonOverdue`, `activeFlexibleCredit` (beserta `cicilanBulanIni` & `simpananRutin`), serta menormalkan `activeFlexibleCredit` melalui `normalizeFlexibleCreditRecord` dari payload real-time `/api/store-credit?mode=member-financials`.
- `src/services/posCheckoutService.ts` — Mengganti pengiriman `store_credit_tenor` dengan `credit_due_date` (`YYYY-MM-DD`) saat `paidCredit > 0`, menambahkan validasi `creditDueDate` wajib diisi, meneruskan `overdue_override` dan `admin_override_auth` (`email`, `password`, `reason`), mengekspor `PosCheckoutResult` untuk penanganan terstruktur HTTP `409/403 OVERDUE_ADMIN_APPROVAL_REQUIRED` dan `403 INVALID_ADMIN_OVERRIDE_CREDENTIALS`, serta memanggil `patchFlexibleCreditCacheAfterPosCheckout(res.flexible_credit)` in-place pada checkout `paidCredit > 0` tanpa memanggil `/api/sync/versions` maupun `invalidateMasterCache('flexible_credits')`.
- `src/services/storeCreditLedgerService.ts` — Mengarahkan pembacaan siklus aktif (`getActiveStoreCreditPlans`, `getMembersWithDebt`, `getSyncedActiveStoreCreditCycles`, `getActiveStoreCreditByMember` tanpa `asOfDate`) ke cache lokal `'flexible_credits'` via `getSyncedActiveFlexibleCredits({ creditType: 'BON_TOKO' })`, pembacaan anggota real-time (`getMemberActiveDebt`, `getMemberUnpaidStoreCreditSummary`) ke `getRealtimeMemberFlexibleCredits(memberId, 'BON_TOKO')`, pembacaan ringkasan global (`getStoreCreditSummary`) ke `getFlexibleCreditsList({ creditType: 'BON_TOKO', status: 'ALL' })`, memperbarui `exportStoreCreditBillingBySatkerExcel` agar bersumber dari `remaining_balance` tanpa bergantung pada `store_credit_schedules`, menambahkan `payStoreCreditInstallment` + `cancelStoreCreditInstallment`, serta menginvalidasi `'flexible_credits'` pada mutasi (`settleStoreCredit`, `payStoreCreditSchedule`, `payStoreCreditInstallment`, `cancelStoreCreditInstallment`, `applyStoreCreditShuOffset`).
- `src/services/failedDebitService.ts` — Memperluas `FailedDebitRecord` & `FailedDebitTransaction` dengan metadata Mesin 3 (`due_date`, `is_overdue`, `addition_count`, `installment_count`, `additions`, `installments`, `monthly_summary`, `yearly_summary`), menambahkan `mapFlexibleCreditToFailedDebitRecord`, membaca status `'active'` dari `getSyncedActiveFlexibleCredits({ creditType: 'DANA_TALANGAN' })`, membaca `'paid_off'`/`'all'` dari `getFlexibleCreditsList`, membaca riwayat dari `getFlexibleCreditDetail`, mewajibkan `dueDate` (`YYYY-MM-DD`) pada `recordOrTopupFailedDebit` (untuk `amount > 0`) dan `importFailedDebitsBatch`, meneruskan `overdue_override` / `admin_override_auth`, melempar `FlexibleCreditOverdueError` pada `409/403 OVERDUE_ADMIN_APPROVAL_REQUIRED`, menambahkan `cancelFailedDebitInstallment`, serta menginvalidasi `'flexible_credits'` pada seluruh mutasi.

## Verification
- `npx tsc --noEmit`: ✅ Exit 0 (setelah semua 3 task).
- `npx tsc -p functions/tsconfig.json --noEmit`: ✅ Exit 0.
- `Select-String -Path src/services/storeCreditLedgerService.ts -Pattern "Gagal Debet" -CaseSensitive:$false`: ✅ 0 match (terminologi bersih).
- `npx vitest run src/utils/failedDebitExcelHelper.test.ts src/utils/failedDebitReceiptPdf.test.ts src/utils/masterSyncCache.test.ts src/shared/engines/flexibleCreditEngine.test.ts src/pages/pos/index.test.tsx src/pages/admin/BukuBesarBonToko.test.tsx src/components/pos/BayarBonModal.test.tsx src/components/pos/StoreCreditScheduleModal.test.tsx src/components/pos/SplitPaymentModal.test.tsx`: ✅ 9 files, 100/100 tests passed.

## Deferred
- **Update 3 unit test service yang masih memakai kontrak & mock legacy (`store_credit_tenor`, URL `/api/store-credit` / `/api/failed-debits?status=active`, input tanpa `dueDate`)** — di luar `files_modified` Plan 118-8 dan dijadwalkan pada wave/plan cutover test berikutnya:
  - `src/services/posCheckoutService.test.ts` (observed: 7/18 tests fail karena test lama mengirim `paidCredit > 0` tanpa `creditDueDate` dan menguji `store_credit_tenor`, sehingga `mockResolvedValueOnce` queue bergeser ke test berikutnya).
  - `src/services/storeCreditLedgerService.test.ts` (observed: 10/25 tests fail karena asserta URL `/api/store-credit` lama alih-alih `/api/flexible-credits` + body `pay_schedule` tanpa `credit_id`).
  - `src/services/failedDebitService.test.ts` (observed: 7/9 tests fail karena mock `recordOrTopupFailedDebit` & `importFailedDebitsBatch` belum menyertakan `dueDate` dan masih mengekspektasi `GET /api/failed-debits?status=active`).
- **UI Caller Update (Wave 5)**: Pemanggilan `processCheckout` (mengirim `creditDueDate` & membuka modal Admin Overdue Override di `src/pages/pos/`), pemanggilan `recordOrTopupFailedDebit` / `importFailedDebitsBatch` (mengirim `dueDate` di `src/pages/admin/GagalDebet.tsx` & `src/components/finance/FailedDebitExportImportModal.tsx`), serta tampilan kolom Mesin 3 di `BukuBesarBonToko.tsx` / `BayarBonModal.tsx` ditangani di plan Wave 5 berikutnya.
