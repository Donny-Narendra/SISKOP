---
phase: 118
plan: 10
completed_at: 2026-12-14T03:58:00Z
---

# Summary: Cutover UI Kasir POS (`MemberCreditBadge`, `SplitPaymentModal`, `POSPage`)

## Results
- 3/3 tasks completed atomically and committed to `main`.
- Frontend TypeScript check (`npx tsc --noEmit`) exited with code `0` after every task.
- Native dialog scan (`alert` / `confirm` / `prompt`) across all 3 modified files exited with code `0` (0 matches).
- `npx vitest run src/pages/pos/index.test.tsx` passed (`1` file, `8/8` tests).

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Perbarui `MemberCreditBadge.tsx` untuk menampilkan saldo Bon Toko berjalan & status `due_date` | `f21bda12` | ✅ |
| 2 | Refaktor `SplitPaymentModal.tsx` — Manual `due_date` Wajib, Preview Akumulasi, & Admin Overdue Override React UI | `6df8197a` | ✅ |
| 3 | Hubungkan `src/pages/pos/index.tsx` dengan `creditDueDate`, `409` Overdue Retry, & Patch Cache | `649da72a` | ✅ |

## Deviations Applied
- **[Rule 3 - Blocking Type Compatibility in `SplitPaymentModal.tsx`]**: `src/components/pos/SplitPaymentModal.test.tsx` (outside `118-10-PLAN.md` `files_modified`) passes `initialFinancials` without `thpSafetyThreshold`, passes `initialStoreCreditTenor` and `maxLoanAgeYears`, and reads `safeTenor` / `monthlyInstallment` from `calculateStoreCreditSimulation`. To keep `npx tsc --noEmit` passing without editing out-of-scope test files, `SplitPaymentModal.tsx` accepts `SplitPaymentFinancials` (normalizing `thpSafetyThreshold` internally), preserves `@deprecated` optional props (`initialStoreCreditTenor`, `maxLoanAgeYears`), exports `calculateFlexibleCreditAccumulationPreview` (`{ previousDebt, newCredit, consolidatedTotal }`) for Mesin 3 UI, and retains `@deprecated` fields on `StoreCreditSimulationResult`.
- **[Rule 2 - Preserve Single-Arg `onFailure` Contract in `src/pages/pos/index.tsx`]**: `src/pages/pos/index.test.tsx` asserts `expect(onFailure).toHaveBeenCalledWith(errorMsg)` with 1 argument. Added optional `onOverdueOverrideRequired?: (res: PosCheckoutResult) => void` on `executePosCheckoutWithRefresh` so `409 OVERDUE_ADMIN_APPROVAL_REQUIRED` and `403 INVALID_ADMIN_OVERRIDE_CREDENTIALS` surface structured `overduePromptDetails` without changing `onFailure`'s argument signature.

## Files Changed
- `src/components/pos/MemberCreditBadge.tsx` — Menampilkan `Bon Toko Berjalan` (`bonBerjalan`) dan `Batas Waktu` (`bonDueDate`) saat `bonBerjalan > 0`, indikator merah `TERLAMBAT / OVERDUE` beserta pesan persetujuan Admin jika terlambat, serta indikator kuning/amber jika jatuh tempo `<= 7` hari, tanpa fetch tambahan di luar `getMemberFinancials(memberId)`.
- `src/components/pos/SplitPaymentModal.tsx` — Menghapus UI pilihan tenor (`1 Bln, 2 Bln, 3 Bln, 6 Bln, 12 Bln, Custom`) dan simulasi batas usia tenor; menambahkan kartu `"Ringkasan Piutang Bon Toko (Mesin 3)"` (`Sisa Bon Sebelumnya`, `Batas Waktu Sebelumnya`, `Tambahan Bon Nota Ini`, `Total Akumulasi Bon Baru`), input wajib `<input type="date">` `"Batas Waktu Pelunasan (due_date)"` berawal kosong (`''`, tanpa default otomatis), serta Banner Merah Overdue dan panel React Persetujuan Admin (`Alasan Persetujuan Overdue` untuk Admin; `Email Admin`, `Password Admin`, `Alasan Persetujuan Overdue` untuk Operator tanpa mengganti sesi kasir) dengan 0 `alert`/`confirm`/`prompt`.
- `src/pages/pos/index.tsx` — Meneruskan `currentUserRole` dari `useOptionalAuth()?.user?.role`, memperbarui `handleCheckoutConfirm` dan `executePosCheckoutWithRefresh` untuk mengirim `creditDueDate`, `overdueOverride`, dan `adminOverrideAuth`, mempertahankan `SplitPaymentModal` tetap terbuka dengan `overduePromptDetails` saat `409 OVERDUE_ADMIN_APPROVAL_REQUIRED` atau `403 INVALID_ADMIN_OVERRIDE_CREDENTIALS`, melampirkan `creditDueDate` pada `lastPayment` saat sukses `paidCredit > 0`, serta tidak melakukan reload `fetchSyncedActivePosMembers` maupun seluruh `flexible_credits` saat checkout.

## Verification
- `npx tsc --noEmit`: ✅ Exit 0 (setelah Task 1, Task 2, dan Task 3).
- `Select-String -Path 'src/components/pos/MemberCreditBadge.tsx','src/components/pos/SplitPaymentModal.tsx','src/pages/pos/index.tsx' -Pattern '\b(alert|confirm|prompt)\s*\('`: ✅ Exit 0 (0 kecocokan).
- `npx vitest run src/pages/pos/index.test.tsx`: ✅ 1 file, `8/8` tests passed.

## Deferred
- **Wave 6 Test Updates**: `src/components/pos/SplitPaymentModal.test.tsx` masih memuat asersi UI tenor lama (`'Pilihan Tenor Angsuran:'`, `'1 Bln'`, `'Proyeksi Usia Lunas:'`) dan dibiarkan utuh sesuai batasan `files_modified` rencana `118-10-PLAN.md` untuk diperbarui di plan test Wave 6.
- **Receipt Template Rendering**: `src/pages/pos/index.tsx` telah meneruskan `creditDueDate` ke `lastPayment` untuk `ReceiptModal`, sedangkan tampilan visual `creditDueDate` di dalam `src/components/pos/ReceiptModal.tsx`, `src/utils/posReceiptPrinter.ts`, dan `src/utils/receiptPdfGenerator.ts` berada di luar cakupan `files_modified` rencana `118-10-PLAN.md`.
