---
phase: 98
plan: 6
wave: 3
depends_on:
  - 98-2
files_modified:
  - src/pages/admin/laporan-keuangan/index.tsx
  - src/pages/admin/laporan-keuangan/index.test.tsx
autonomous: true
gap_closure: false

must_haves:
  truths:
    - "Ketika filter tanggal mulai Laporan Keuangan dimulai tepat tanggal 1 bulan M (YYYY-MM-01) dan terdapat arsip monthly_closings bulan M-1 (atau Des Y-1 saat Jan), getCashFlowReport mengambil openingBalance langsung dari closing_cash_balance arsip tersebut tanpa pemindaian seluruh riwayat pra-periode."
    - "Ketika tanggal mulai bukan tanggal 1 atau arsip bulan M-1 tidak tersedia / tabel belum ada / mock uji parsial, getCashFlowReport melakukan fallback mulus ke perhitungan live fetchPriorCashFlowRows + fetchPriorSalesRows tanpa regresi pada test existing."
    - "UI KPI Saldo Kas Bersih Brankas dan baris SALDO-AWAL menampilkan badge indikator sinkronisasi arsip bulan sebelumnya saat openingBalanceSource === 'monthly_closing'."
  artifacts:
    - "src/pages/admin/laporan-keuangan/index.tsx"
    - "src/pages/admin/laporan-keuangan/index.test.tsx"
---

# Plan 98.6: Integrasi Estafet Saldo Kas Awal dari Arsip `monthly_closings` di `/admin/laporan-keuangan`

## Objective
Menghubungkan `getCashFlowReport` dan tampilan KPI/tabel Arus Kas di `src/pages/admin/laporan-keuangan/index.tsx` agar saat periode filter dimulai tanggal 1 bulan `M`, saldo kas awal (`openingBalance`) langsung diambil dari `closing_cash_balance` arsip `monthly_closings` bulan `M-1` (dengan fallback mulus dan penjagaan ketat terhadap mock Supabase parsial di `index.test.tsx`), disertai badge indikator sinkronisasi arsip pada UI.

## Context
Load these files for context:
- `.gsd/SPEC.md`
- `.gsd/ROADMAP.md` (`### Phase 98:`)
- `.gsd/phases/98/RESEARCH.md` (Section 5: `LaporanKeuangan` Integration & Critical Test Compatibility Warning)
- `src/pages/admin/laporan-keuangan/index.tsx` (lines 60-85, 834-1006, 2189-2210, 2784-2810, 3163-3197)
- `src/pages/admin/laporan-keuangan/index.test.tsx` (lines 2870-2910)
- `src/services/monthlyClosingService.ts` (`getMonthNameId`)

## Tasks

<task type="auto">
  <name>Implement M-1 monthly_closings Carry-Forward Lookup & Sync Indicator Badge in laporan-keuangan/index.tsx</name>
  <files>
    src/pages/admin/laporan-keuangan/index.tsx
  </files>
  <action>
    Perbarui `src/pages/admin/laporan-keuangan/index.tsx` untuk memanfaatkan arsip `monthly_closings` bulan `M-1` secara defensif.

    Steps:
    1. Perluas interface `CashFlowData` (sekitar baris 70-77) dengan dua properti opsional:
       ```ts
       openingBalanceSource?: 'monthly_closing' | 'live_scan';
       openingBalanceArchive?: {
         fiscalYear: number;
         periodMonth: number;
         cutoffDate: string;
       } | null;
       ```
    2. Buat helper pure & async `fetchApprovedMonthlyClosingForPriorMonth(startDate: string)`:
       - Periksa `const match = /^(\d{4})-(\d{2})-01$/.exec(String(startDate || '').slice(0, 10));` — jika tidak cocok (misalnya tanggal mulai pertengahan bulan seperti `2026-11-15`), langsung return `null`.
       - Hitung `year = Number(match[1])`, `month = Number(match[2])`, dan `prevYear = month === 1 ? year - 1 : year`, `prevMonth = month === 1 ? 12 : month - 1`.
       - Lakukan query defensif ke `supabase.from('monthly_closings')`:
         - Periksa `if (!t || typeof t.select !== 'function') return null;`.
         - Bangun query `let q = t.select('fiscal_year, period_month, cutoff_date, closing_cash_balance');`.
         - Terapkan `.eq('fiscal_year', prevYear).eq('period_month', prevMonth)` **HANYA** jika `typeof q?.eq === 'function'`.
         - Jika `typeof q?.maybeSingle === 'function'`, gunakan `maybeSingle()`; jika tidak (seperti `createStatefulMockFrom` di `index.test.tsx:2893-2897` yang hanya menyediakan `{ select: () => ({ range }) }`), gunakan `fetchAllPaginatedSafe(() => q)` lalu cari row yang memiliki `Number(r.fiscal_year) === prevYear && Number(r.period_month) === prevMonth`!
         - Bungkus seluruh blok dalam `try { ... } catch { return null; }`. Bila ada error atau `closing_cash_balance === undefined || closing_cash_balance === null`, return `null`.
    3. Perbarui `getCashFlowReport` (baris 860-866 & 997-1004):
       - Jalankan `const priorMonthlyArchive = await fetchApprovedMonthlyClosingForPriorMonth(startDate);`.
       - Jika `priorMonthlyArchive !== null`:
         - Set `openingBalance = Math.round(Number(priorMonthlyArchive.closing_cash_balance))` dan **lewati** pemanggilan mahal `fetchPriorCashFlowRows` & `fetchPriorSalesRows`!
         - Set `openingBalanceSource = 'monthly_closing'` dan `openingBalanceArchive = { fiscalYear: priorMonthlyArchive.fiscal_year, periodMonth: priorMonthlyArchive.period_month, cutoffDate: priorMonthlyArchive.cutoff_date }`.
       - Jika `priorMonthlyArchive === null`:
         - Jalankan blok eksisting `fetchPriorCashFlowRows(startBoundaryIso)` + `fetchPriorSalesRows(startBoundaryIso)` + `computeOpeningBalanceFromRows`.
         - Set `openingBalanceSource = 'live_scan'`, `openingBalanceArchive = null`.
       - Sertakan `openingBalanceSource` dan `openingBalanceArchive` pada objek return `getCashFlowReport`.
    4. Perbarui UI pada `LaporanKeuanganContent`:
       - Di kartu KPI `Saldo Kas Bersih Brankas` (sekitar baris 2797-2803, di bawah `data-testid="vault-opening-balance-subtext"`): bila `cashFlowData?.openingBalanceSource === 'monthly_closing' && cashFlowData?.openingBalanceArchive`, tampilkan badge emerald kompak (`data-testid="vault-archive-sync-badge"`):
         `Tersinkron Arsip ${getMonthNameId(cashFlowData.openingBalanceArchive.periodMonth)} ${cashFlowData.openingBalanceArchive.fiscalYear}`.
       - Di baris `data-testid="cashflow-opening-balance-row"` (kolom Kategori sekitar baris 3183-3186): tampilkan badge `Arsip ${getMonthNameId(...)}` di samping pill `Saldo Bawaan` saat `openingBalanceSource === 'monthly_closing'`.

    AVOID: Memanggil `.eq().maybeSingle()` secara membabi-buta tanpa cek `typeof q?.eq === 'function'` karena `index.test.tsx:2893-2897` mengembalikan mock hanya dengan `.select().range(...)` untuk tabel tak dikenal, yang akan melempar `TypeError: q.eq is not a function` dan mematahkan test lama!
    USE: Guard `typeof q?.eq === 'function'` dan fallback `fetchAllPaginatedSafe` + `try/catch` yang aman.
  </action>
  <verify>
    Jalankan `npx tsc --noEmit && npx vitest run src/pages/admin/laporan-keuangan/index.test.tsx`.
  </verify>
  <done>
    `getCashFlowReport` menggunakan `monthly_closings` `M-1` saat tanggal awal `YYYY-MM-01`, tampilkan badge sinkronisasi arsip di UI, dan seluruh test existing di `index.test.tsx` (5.500+ baris) tetap hijau 100%.
  </done>
</task>

<task type="auto">
  <name>Add Regression Unit Tests for Archive Carry-Forward & Fallback in laporan-keuangan/index.test.tsx</name>
  <files>
    src/pages/admin/laporan-keuangan/index.test.tsx
  </files>
  <action>
    Tambahkan suite unit test di bagian akhir `src/pages/admin/laporan-keuangan/index.test.tsx` yang menguji integrasi carry-forward `monthly_closings` pada `getCashFlowReport` dan rendering badge UI.

    Steps:
    1. Test **Carry-Forward Hit (filter `2026-11-01` .. `2026-11-30`)**:
       - Mock `monthly_closings` mengembalikan `{ fiscal_year: 2026, period_month: 10, cutoff_date: '2026-10-31', closing_cash_balance: 18500000 }`.
       - Pastikan `getCashFlowReport('2026-11-01', '2026-11-30', 'all')` menghasilkan `openingBalance === 18500000`, `openingBalanceSource === 'monthly_closing'`, `openingBalanceArchive.periodMonth === 10`, dan TIDAK memindai transaksi pra-November (`cash_flow` `.lt('created_at', ...)` tidak dipanggil).
    2. Test **Cross-Year Januari Hit (filter `2027-01-01` .. `2027-01-31`)**:
       - Memverifikasi pencarian arsip mengarah ke `(fiscal_year = 2026, period_month = 12)`.
    3. Test **Non-Day-1 Bypass & Missing Archive Fallback**:
       - Untuk `startDate = '2026-11-15'`, `monthly_closings` tidak dipakai dan `openingBalanceSource === 'live_scan'`.
       - Untuk `monthly_closings` kosong atau mock parsial tanpa `.eq()`, `getCashFlowReport` fallback mulus ke `live_scan`.
    4. Test UI render `LaporanKeuanganContent` (atau komponen halaman dengan `initialCashFlowData` berproperti `openingBalanceSource: 'monthly_closing'`) menampilkan teks `Tersinkron Arsip Oktober 2026` di `data-testid="vault-archive-sync-badge"`.

    AVOID: Mengubah mock global `createStatefulMockFrom` yang dipakai ratusan test lama di `index.test.tsx`.
    USE: `mockImplementationOnce` atau blok `describe` terisolasi dengan cleanup `beforeEach` yang rapi.
  </action>
  <verify>
    Jalankan `npx vitest run src/pages/admin/laporan-keuangan/index.test.tsx`.
  </verify>
  <done>
    Seluruh unit test di `src/pages/admin/laporan-keuangan/index.test.tsx` (lama maupun baru) lulus 100%.
  </done>
</task>

## Must-Haves
- [ ] `getCashFlowReport` membaca `closing_cash_balance` dari `monthly_closings` `M-1` saat `startDate` berformat `YYYY-MM-01` (termasuk lintas tahun Jan -> Des `Y-1`), tanpa mematahkan mock parsial test existing.
- [ ] Fallback otomatis ke live scan saat tanggal bukan hari ke-1 atau arsip `M-1` belum disahkan.
- [ ] Badge sinkronisasi arsip tampil di KPI `Saldo Kas Bersih Brankas` & baris `SALDO-AWAL`.

## Success Criteria
- [ ] `npx tsc --noEmit` exit code 0.
- [ ] `npx vitest run src/pages/admin/laporan-keuangan/index.test.tsx` exit code 0.
