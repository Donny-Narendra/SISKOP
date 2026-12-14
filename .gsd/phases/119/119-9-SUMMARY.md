---
phase: 119
plan: 9
completed_at: 2026-12-14T16:49:30+07:00
duration_minutes: 12
---

# Summary: Plan 119.9 — Clearance UI, `RESIGNED_DEBT` Collection Tab, & PDF Exporters (`/admin/clearance` & `/admin/kliring`)

## Results
- `3/3` tasks completed and committed atomically
- Upgraded `src/services/settlementService.ts` for 3-engine clearance preview (`member_deposits`, `loans`, `flexible_credits`), frozen SHU basis, waterfall breakdown, 4-mode settlement execution (`processClearanceSettlement`), residual debt queries (`getResidualDebts`), settlement history (`getSettlementHistory`), and `SISA_KLIRING` installment payment/cancellation with 4-cache invalidation
- Upgraded `src/components/settlement/ClearanceActionModal.tsx` (Defisit A `PAY_NOW` vs Defisit B `INSTALLMENT` with required manual `due_date` and live deterministic `waterfall_preview` table, frozen SHU preview) and created `src/components/settlement/ResidualDebtPaymentModal.tsx` (`Angsuran ke-n` + React `useFeedback().showConfirm` cancel installment flow)
- Built 3-tab `src/pages/admin/SettlementClearance.tsx` (Tab 1: 3-Engine Kliring; Tab 2: Daftar Penagihan Eks-Anggota `RESIGNED_DEBT` + `Cetak Surat Tagihan (PDF)`; Tab 3: Riwayat Kliring `member_settlements` + `Berita Acara Kliring (PDF)` + locked/unlocked `Surat Keterangan Lunas & Bebas Tanggungan (PDF)`), updated `src/components/settlement/ClearancePrintTemplate.tsx` (F4 3-engine + SHU sheet), and added `/admin/kliring` route alias in `src/App.tsx`
- `0` native browser dialogs (`alert`/`confirm`/`prompt`), `0` legacy `PENDING_RESIGNED`/`READY_TO_RESIGN` workflow references, and strict terminology lock (`"Gagal Debet (Dana Talangan)"` for `DANA_TALANGAN`)

## Tasks Completed
| Task | Description | Commit | Status |
|------|-------------|--------|--------|
| 1 | Upgrade `settlementService.ts` for 3-engine preview, 4 atomic modes, residual debts, and cache invalidation | `f1b8d4c4` | ✅ |
| 2 | Upgrade `ClearanceActionModal.tsx` and create `ResidualDebtPaymentModal.tsx` | `c73bd133` | ✅ |
| 3 | Build 3-tab `SettlementClearance.tsx`, update `ClearancePrintTemplate.tsx`, and add `/admin/kliring` route alias | `9863c266` | ✅ |

## Deviations Applied
- **[Rule 1 - Compatibility] Preserved legacy unit-test payload/shape compatibility in `settlementService.ts`**: Conditionally attached optional 3-engine fields on `DepositSettlementDetail` and `LoanSettlementDetail` only when present and preserved optional `mode` pass-through in `processClearanceSettlement` for backward-compatible wrappers (`processInstantPayoff`, `processDebtorTransition`, `processClearance`) so all existing tests in `src/services/settlementService.test.ts` and `src/services/memberSyncCache.test.ts` continue passing without out-of-scope test edits.
- **[Rule 3 - Blocking] Added optional legacy callback bridge on `ClearanceActionModalProps`**: Temporarily retained optional `onConfirmInstantPayoff` and `onConfirmDebtorTransition` props alongside `onConfirmSettlement` in Task 2 so `npx tsc --noEmit` succeeded cleanly before Task 3 updated `SettlementClearance.tsx`.

## Files Changed
- `src/services/settlementService.ts` — Extended 3-engine/SHU/waterfall/residual-debt/history interfaces, added `processClearanceSettlement`, `getResidualDebts`, `getSettlementHistory`, `paySisaKliringInstallment`, and `cancelSisaKliringInstallment` with master cache invalidation (`anggota`, `member_deposits`, `active_loans`, `flexible_credits`).
- `src/components/settlement/ClearanceActionModal.tsx` — Rebuilt modal for 3-engine summary, frozen SHU basis, Surplus/Impas/Defisit A (`PAY_NOW`)/Defisit B (`INSTALLMENT`) with non-prefilled required `due_date`, live waterfall table, and exported `formatFlexibleCreditLabel` (`"Gagal Debet (Dana Talangan)"`).
- `src/components/settlement/ResidualDebtPaymentModal.tsx` — Created modal for `Angsuran ke-n` payment and `useFeedback().showConfirm`-guarded installment cancellation with automatic `RESIGNED_DEBT <-> RESIGNED` transition messaging.
- `src/App.tsx` — Added `/admin/kliring` alias route pointing to `<SettlementClearance />` alongside `/admin/clearance`.
- `src/components/settlement/ClearancePrintTemplate.tsx` — Updated F4 print sheet with Simpanan (Mesin 2 + `BELANJA` legal exit note), Pinjaman Berjadwal (Mesin 1), Piutang Bergulir (Mesin 3), Net Settlement + Waterfall simulation, and Frozen SHU Basis.
- `src/pages/admin/SettlementClearance.tsx` — Built 3-tab Clearance workspace, `jsPDF` generators (`Surat Pengakuan Sisa Kewajiban & Tagihan`, `Berita Acara Kliring`, `Surat Keterangan Lunas & Bebas Tanggungan` gated by `surat_lunas_unlocked`), and zero native browser dialogs.

## Verification
- `npx tsc --noEmit`: ✅ Passed (exit code `0`)
- `npx vitest run src/services/settlementService.test.ts src/services/memberSyncCache.test.ts`: ✅ Passed (`2` files, `21/21` tests passed)
- `npm run build`: ✅ Passed (Vite production build `2319` modules transformed in `1.70s`; `dist/index.html` restored cleanly via `git checkout` to keep plan diff strictly scoped)
- Native dialog scan (`Select-String ... "\b(alert|confirm|prompt)\s*\(|window\.(alert|confirm|prompt)"` across all 6 touched files): ✅ Passed (`0` matches)
- Legacy status scan (`Select-String ... "PENDING_RESIGNED|READY_TO_RESIGN"` across all 5 settlement files): ✅ Passed (`0` matches)
- Terminology lock scan (`DANA_TALANGAN` -> `"Gagal Debet (Dana Talangan)"`): ✅ Passed

## Deferred
- Live browser UI screenshot verification for `/admin/clearance` and `/admin/kliring` across all 3 tabs and PDF downloads is deferred to Wave 6 E2E execution (`119-14-PLAN.md`).
