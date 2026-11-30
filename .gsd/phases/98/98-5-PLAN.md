---
phase: 98
plan: 5
wave: 4
depends_on:
  - 98-2
  - 98-3
  - 98-4
files_modified:
  - src/pages/admin/MonthlyClosing.tsx
  - src/pages/admin/MonthlyClosing.test.tsx
autonomous: true
gap_closure: false

must_haves:
  truths:
    - "Halaman /admin/tutup-bulan menampilkan panel/tabel Rincian Posisi Keuangan per Anggota Akhir Bulan lengkap dengan pencarian NRP/Nama, filter status, paginasi 10/25/50/100, badge Aktif vs Keluar / Kliring, dan baris TOTAL SELURUH ANGGOTA yang cocok 100% dengan Bagian 1."
    - "Halaman /admin/tutup-bulan menyediakan tombol Ekspor Excel (.xlsx) yang menghasilkan workbook multi-sheet via exportMonthlyClosingExcel."
    - "Kedua pemanggil PDF di MonthlyClosing.tsx (tombol Cetak Berita Acara (PDF) utama maupun tombol Unduh PDF per baris di Tabel Arsip 12 Bulan) meneruskan memberSummaries ke exportMonthlyClosingPdf."
    - "Setelah mengesahkan/memperbarui bulan M, tabel arsip 12 bulan memuat ulang getMonthlyClosingsByYear agar angka bulan M+1..12 hasil Soft Archive Cascade Refresh langsung terperbarui."
  artifacts:
    - "src/pages/admin/MonthlyClosing.tsx"
    - "src/pages/admin/MonthlyClosing.test.tsx"
---

# Plan 98.5: Panel Rincian Per Anggota, Ekspor Excel (.xlsx) & Integrasi PDF Lampiran pada `/admin/tutup-bulan`

## Objective
Memperkaya halaman `/admin/tutup-bulan` (`src/pages/admin/MonthlyClosing.tsx`) dengan panel **Rincian Posisi Keuangan per Anggota Akhir Bulan** (pencarian, filter status, paginasi `10/25/50/100`, baris `TOTAL SELURUH ANGGOTA`), tombol **Ekspor Excel (.xlsx)**, pembaruan otomatis tabel arsip setelah *Soft Archive Cascade Refresh*, serta penerusan `memberSummaries` pada kedua tombol cetak/unduh PDF.

## Context
Load these files for context:
- `.gsd/SPEC.md`
- `.gsd/ROADMAP.md` (`### Phase 98:`)
- `.gsd/phases/98/RESEARCH.md` (Section 3.3 & Section 4.3)
- `src/pages/admin/MonthlyClosing.tsx`
- `src/services/monthlyClosingService.ts`
- `src/utils/monthlyClosingPdfExporter.ts`
- `src/utils/monthlyClosingExcelExporter.ts`

## Tasks

<task type="auto">
  <name>Add Member Breakdown Panel, Excel Export Button & Cascade Reload in MonthlyClosing.tsx</name>
  <files>
    src/pages/admin/MonthlyClosing.tsx
  </files>
  <action>
    Perbarui `src/pages/admin/MonthlyClosing.tsx` untuk menambahkan panel Rincian Per Anggota, tombol Ekspor Excel, dan hidrasi/reload arsip pasca-cascade.

    Steps:
    1. Tambahkan helper pure yang diekspor (agar mudah diuji tanpa `@testing-library/react`):
       - `filterAndSummarizeMemberRows(rows: MonthlyMemberSummaryRow[], searchQuery: string, statusFilter: 'ALL' | 'ACTIVE' | 'RESIGNED')`: memfilter `memberNrp`/`memberName` dan status, sekaligus mengembalikan total seluruh anggota (`allTotals`: `pokok`, `wajib`, `belanja`, `lebaran`, `savingsTotal`, `loan`, `storeCredit`) dan total hasil filter.
       - `buildMonthlyClosingPdfInput` / atau state terkelola untuk menyimpan `archivedMemberRows` saat bulan terpilih berstatus sudah disahkan (`getMonthlyMemberSummaries(targetYear, targetMonth)` bersama `loadMonthData`, fallback ke `calcSnapshot.memberSummaries ?? []`).
    2. Tambahkan opsional props `MonthlyClosingProps` (`initialFiscalYear?`, `initialPeriodMonth?`, `initialSnapshot?`, `initialClosings?`, `initialMemberSummaries?`) — menjaga `export default function MonthlyClosing(props?: MonthlyClosingProps)` tetap kompatibel dengan `<Route element={<MonthlyClosing />} />` di `App.tsx`.
    3. Tambahkan state & UI untuk:
       - **Tombol Ekspor Excel (.xlsx)** di header toolbar (dan/atau header panel Rincian Anggota), memanggil `getKoperasiProfile().catch(() => undefined)` dan `exportMonthlyClosingExcel({ snapshot, record: currentRecord, memberSummaries: activeMemberSummaries, profile, minutesNumber, meetingDate, attendees, evaluationNotes, autoSave: true })`, lengkap dengan toast feedback sukses/gagal.
       - **Panel Baru (antara Bagian 2 dan Bagian 3)**: *3. Rincian Posisi Keuangan per Anggota Akhir Bulan ({snapshot.cutoffDate})* (geser penomoran Bagian 3 Form menjadi `4.` dan Bagian 4 Tabel Arsip menjadi `5.`, atau beri judul sub-bagian yang jelas dan rapi):
         - Toolbar pencarian input NRP/Nama + filter status (`Semua`, `Aktif`, `Keluar / Kliring`) + dropdown page size (`10`, `25`, `50`, `100`) + info rentang `Menampilkan X–Y dari Z anggota` & tombol Prev/Next.
         - Kolom tabel: `No`, `NRP`, `Nama Anggota`, `Status` (badge hijau `Aktif` atau amber/rose `Keluar / Kliring`), `Simp. Pokok`, `Simp. Wajib`, `Simp. Belanja`, `Simp. Lebaran`, `Total Simpanan`, `Sisa Pinjaman`, `Sisa Bon Toko`.
         - Footer baris `TOTAL SELURUH ANGGOTA` (`bg-slate-100 font-bold`) yang menampilkan penjumlahan seluruh anggota bulan terpilih (`allTotals`) agar langsung terbaca klop 100% dengan Bagian 1 (kartu Kewajiban Simpanan & Piutang).
       - Indikator badge kecil di Header ketika `snapshot.rollForwardSource?.mode === 'roll_forward'`: `Estafet dari ${getMonthNameId(snapshot.rollForwardSource.periodMonth)} ${snapshot.rollForwardSource.fiscalYear}`.
    4. Pada `handleSaveMonthlyClosing`:
       - Setelah `await saveMonthlyClosing(...)` sukses, panggil `const refreshedClosings = await getMonthlyClosingsByYear(fiscalYear); setYearlyClosings(refreshedClosings);` (bukan sekadar splice lokal satu item!) sehingga apabila terjadi *Soft Archive Cascade Refresh* pada bulan `M+1..12`, seluruh tabel arsip langsung menampilkan angka terbaru.

    AVOID: Mengasumsikan `setYearlyClosings` cukup meng-update 1 baris `saved` saja, karena *Cascade Refresh* bisa memperbarui saldo kas dan SHU bulan `M+1..12` di server.
    USE: `getMonthlyClosingsByYear(fiscalYear)` setelah `saveMonthlyClosing` dan dynamic `Math.min(page, totalPages)` saat pencarian/filter berubah (reset ke halaman 1).
  </action>
  <verify>
    Jalankan `npx tsc --noEmit`.
  </verify>
  <done>
    `MonthlyClosing.tsx` memiliki tombol Ekspor Excel, panel Rincian Anggota (search, status filter, paginasi `10/25/50/100`, baris `TOTAL SELURUH ANGGOTA`), badge mode estafet, dan reload arsip penuh pasca-simpan.
  </done>
</task>

<task type="auto">
  <name>Forward memberSummaries on Both PDF Callers in MonthlyClosing.tsx</name>
  <files>
    src/pages/admin/MonthlyClosing.tsx
  </files>
  <action>
    Pastikan kedua pemanggil `exportMonthlyClosingPdf` di `src/pages/admin/MonthlyClosing.tsx` mengirimkan `memberSummaries` agar Lampiran Halaman 2+ selalu ikut tercetak.

    Steps:
    1. Ekstrak dan ekspor helper reusable agar dapat diuji unit secara langsung:
       - `downloadMonthlyRowPdf({ rec, currentPeriodMonth, currentSnapshot })`:
         - Untuk **pemanggil 1 (`handlePrintCurrentPdf`, baris 224-242)**: kirim `memberSummaries: snapshot.memberSummaries ?? []` ke `exportMonthlyClosingPdf(...)` agar Halaman 1 dan Halaman 2 berasal dari snapshot identik.
         - Untuk **pemanggil 2 (`handleDownloadRowPdf`, baris 244-269)**: muat secara paralel `[profile, rowSnapshot, archivedMembers]` dengan `getMonthlyMemberSummaries(rec.fiscal_year, rec.period_month).catch(() => [])`; bila `archivedMembers.length > 0 && rec.ytd_revenue !== undefined`, konversi `memberSummaries = archivedMembers.map(toMonthlyMemberSummaryRow)` dan bangun `pdfSnapshot = buildSnapshotFromClosingRecord(rec, memberSummaries)` agar arsip yang sudah disahkan 100% klop antara Halaman 1 dan Lampiran Halaman 2+; jika arsip member kosong atau `rec` arsip lama pra-Phase-98 (`rec.ytd_revenue === undefined`), gunakan `pdfSnapshot = rowSnapshot` dan `memberSummaries = archivedMembers.length > 0 ? archivedMembers.map(toMonthlyMemberSummaryRow) : rowSnapshot.memberSummaries ?? []`; lalu teruskan `{ snapshot: pdfSnapshot, record: rec, memberSummaries, profile, autoSave: true }` ke `exportMonthlyClosingPdf(...)`.

    AVOID: Lupa mem-pass `memberSummaries` di `handleDownloadRowPdf` (tombol `Unduh PDF` di tabel arsip 12 bulan), yang akan menghasilkan PDF tanpa lampiran daftar anggota saat diunduh dari baris arsip.
    USE: `getMonthlyMemberSummaries` dengan fallback `rowSnapshot.memberSummaries ?? []` dan ekspor helper pembentuk payload untuk pengujian unit.
  </action>
  <verify>
    Periksa seluruh pemanggilan `exportMonthlyClosingPdf(` di `src/pages/admin/MonthlyClosing.tsx` semuanya menyertakan `memberSummaries` dan jalankan `npx tsc --noEmit`.
  </verify>
  <done>
    Kedua tombol PDF di `MonthlyClosing.tsx` (`handlePrintCurrentPdf` & `handleDownloadRowPdf`) meneruskan `memberSummaries` ke `exportMonthlyClosingPdf`.
  </done>
</task>

<task type="auto">
  <name>Create Component & Helper Unit Tests in src/pages/admin/MonthlyClosing.test.tsx</name>
  <files>
    src/pages/admin/MonthlyClosing.test.tsx
  </files>
  <action>
    Buat suite pengujian `src/pages/admin/MonthlyClosing.test.tsx` mengikuti pola `TutupBuku.test.tsx` (`renderToStaticMarkup` dari `react-dom/server` + mock router/layout/context — tanpa `@testing-library/react` karena tidak terpasang di `package.json`).

    Steps:
    1. Uji `renderToStaticMarkup(<MonthlyClosing initialFiscalYear={2026} initialPeriodMonth={11} initialSnapshot={sampleSnapshot} initialClosings={[...]} initialMemberSummaries={sampleMembers} />)`:
       - Pastikan judul panel `Rincian Posisi Keuangan per Anggota Akhir Bulan` terender.
       - Pastikan badge status `Aktif` dan `Keluar / Kliring`, NRP & nama anggota, angka 4 jenis simpanan, `Total Simpanan`, `Sisa Pinjaman`, `Sisa Bon Toko`, baris `TOTAL SELURUH ANGGOTA`, dan tombol `Ekspor Excel (.xlsx)` terender akurat.
    2. Uji fungsi pure `filterAndSummarizeMemberRows` untuk pencarian NRP/Nama, filter status `ACTIVE` vs `RESIGNED`, dan konsistensi `allTotals` terhadap `sampleSnapshot`.
    3. Uji helper pemanggil PDF baris arsip (`handleDownloadRowPdf` / `downloadMonthlyRowPdf`) memanggil `getMonthlyMemberSummaries` dan meneruskan `memberSummaries` non-kosong ke `exportMonthlyClosingPdf` (serta fallback ke `rowSnapshot.memberSummaries` bila arsip member belum ada).

    AVOID: Mengimpor `@testing-library/react` atau `@testing-library/jest-dom` karena tidak tersedia di `node_modules`.
    USE: `renderToStaticMarkup` dan pemanggilan langsung exported helpers dengan mock `vi.mock`.
  </action>
  <verify>
    Jalankan `npx tsc --noEmit && npx vitest run src/pages/admin/MonthlyClosing.test.tsx`.
  </verify>
  <done>
    Seluruh unit test di `src/pages/admin/MonthlyClosing.test.tsx` lulus 100% dan `npx tsc --noEmit` bersih tanpa error.
  </done>
</task>

## Must-Haves
- [ ] Panel Rincian Posisi Keuangan per Anggota (search, status filter, paginasi `10/25/50/100`, baris `TOTAL SELURUH ANGGOTA`) & tombol Ekspor Excel (.xlsx) berfungsi di `MonthlyClosing.tsx`.
- [ ] Kedua pemanggil PDF di `MonthlyClosing.tsx` mengirim `memberSummaries` ke `exportMonthlyClosingPdf`.
- [ ] `src/pages/admin/MonthlyClosing.test.tsx` lulus 100%.

## Success Criteria
- [ ] `npx tsc --noEmit` exit code 0.
- [ ] `npx vitest run src/pages/admin/MonthlyClosing.test.tsx` exit code 0.
