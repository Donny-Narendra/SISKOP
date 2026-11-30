---
phase: 98
plan: 4
wave: 3
depends_on:
  - 98-2
files_modified:
  - src/utils/monthlyClosingExcelExporter.ts
  - src/utils/monthlyClosingExcelExporter.test.ts
autonomous: true
gap_closure: false

must_haves:
  truths:
    - "exportMonthlyClosingExcel menghasilkan workbook Excel (.xlsx) multi-sheet: Sheet 1 'Ringkasan Neraca & SHU' dan Sheet 2 'Rincian Per Anggota'."
    - "Sheet 2 membekukan baris header (frozen), memformat angka rupiah secara konsisten ('#,##0'), menampilkan status Aktif / Keluar, 4 simpanan, Total Simpanan, Sisa Pinjaman, Sisa Bon Toko, Belanja YTD, dan Margin Angs. YTD, serta baris TOTAL SELURUH ANGGOTA yang klop 100% dengan Sheet 1."
    - "Ekspor menggunakan dynamic import('exceljs') agar tidak membebani initial bundle dan aman dijalankan pada lingkungan Vitest Node (autoSave = false)."
  artifacts:
    - "src/utils/monthlyClosingExcelExporter.ts"
    - "src/utils/monthlyClosingExcelExporter.test.ts"
---

# Plan 98.4: Utilitas Ekspor Excel Multi-Sheet Rekap Bulanan & Rincian Per Anggota

## Objective
Membuat `src/utils/monthlyClosingExcelExporter.ts` berbasis `exceljs` (dynamic import) untuk mengekspor Rekap Akhir Bulan menjadi file `.xlsx` dua sheet (`Ringkasan Neraca & SHU` dan `Rincian Per Anggota`) beserta unit test yang memverifikasi struktur sheet, format mata uang, freeze pane, dan rekonsiliasi total antara Sheet 1 dan Sheet 2.

## Context
Load these files for context:
- `.gsd/SPEC.md`
- `.gsd/ROADMAP.md` (`### Phase 98:`)
- `.gsd/phases/98/RESEARCH.md` (Section 4.2: ExcelJS Exporter Conventions)
- `src/utils/failedDebitExcelHelper.ts` (lines 70-150 for dynamic import & styling conventions)
- `src/services/monthlyClosingService.ts` (`MonthlyClosingSnapshot`, `MonthlyClosingRecord`, `MonthlyMemberSummaryRow`, `getMonthNameId`)

## Tasks

<task type="auto">
  <name>Implement Multi-Sheet ExcelJS Exporter in src/utils/monthlyClosingExcelExporter.ts</name>
  <files>
    src/utils/monthlyClosingExcelExporter.ts
  </files>
  <action>
    Buat modul `src/utils/monthlyClosingExcelExporter.ts` mengikuti konvensi `failedDebitExcelHelper.ts` (dynamic `import('exceljs')`, `import type ExcelJSType from 'exceljs'`, guard `typeof window === 'undefined' || typeof document === 'undefined'`).

    Steps:
    1. Ekspor interface `ExportMonthlyClosingExcelParams`:
       - `snapshot: MonthlyClosingSnapshot`
       - `record?: MonthlyClosingRecord | null`
       - `memberSummaries?: MonthlyMemberSummaryRow[]`
       - `profile?: Partial<KoperasiProfile>`
       - `minutesNumber?: string`
       - `meetingDate?: string`
       - `attendees?: string`
       - `evaluationNotes?: string`
       - `autoSave?: boolean`
    2. Implementasikan `export async function exportMonthlyClosingExcel(params: ExportMonthlyClosingExcelParams): Promise<ExcelJSType.Workbook>`:
       - Load `const ExcelJS = (await import('exceljs')).default;`.
       - **Sheet 1 (`Ringkasan Neraca & SHU`)**:
         - Kop koperasi (`nama_koperasi`, `alamat`, `telepon`), Judul `REKAPITULASI AKHIR BULAN & KINERJA USAHA`, metadata `Periode`, `Cut-Off`, `Status`, `Nomor BA`, `Tanggal Rapat`, `Hadir`.
         - Tabel I: Posisi Kas & Neraca Akhir Bulan (`Saldo Kas Awal Bulan`, `Kas Masuk Bulan Ini`, `Kas Keluar Bulan Ini`, `Saldo Kas Akhir Brankas`, `Total Simpanan Anggota`, `  - Simpanan Pokok`, `  - Simpanan Wajib`, `  - Simpanan Belanja`, `  - Simpanan Lebaran`, `Sisa Piutang Pinjaman (${snapshot.activeLoanCount} berkas)`, `Sisa Piutang Bon Toko`, `Valuasi Persediaan Barang`).
         - Tabel II: Kinerja Usaha & SHU Sementara (kolom `Komponen`, `Bulan ${monthName}`, `Akumulasi YTD Jan–${monthName}`): `Omzet Penjualan POS`, `HPP / Harga Modal`, `Laba Kotor`, `Realisasi Margin Pembiayaan`, `Koreksi Stock Opname` (selalu tampil atau bila non-zero), `Beban Operasional`, `SHU / Laba Bersih Sementara`.
         - Bagian III: Catatan Evaluasi Rapat Pengurus.
         - Format seluruh kolom nominal dengan `numFmt = '#,##0'`, header tabel gelap (`FF0F172A` teks putih bold), dan lebar kolom rapi.
       - **Sheet 2 (`Rincian Per Anggota`)**:
         - Header judul periode di baris 1–2, lalu baris header tabel di baris 4 dengan 13 kolom:
           `No`, `NRP`, `Nama Anggota`, `Status`, `Simp. Pokok`, `Simp. Wajib`, `Simp. Belanja`, `Simp. Lebaran`, `Total Simpanan`, `Sisa Pinjaman`, `Sisa Bon Toko`, `Belanja YTD`, `Margin Angs. YTD`.
         - Konfigurasi freeze pane pada header tabel (`views: [{ state: 'frozen', ySplit: headerRowNumber, showGridLines: true }]`).
         - Isi data dari `rows = memberSummaries ?? snapshot.memberSummaries ?? []` (kolom status `'Aktif'` atau `'Keluar / Kliring'`, angka rupiah berformat `'#,##0'`).
         - Tambahkan baris penutup `TOTAL SELURUH ANGGOTA` (bold, fill `FFF1F5F9`) yang menjumlahkan 9 kolom numerik (`Simp. Pokok` s/d `Margin Angs. YTD`), memastikan total `Pokok`, `Wajib`, `Belanja`, `Lebaran`, `Total Simpanan`, `Sisa Pinjaman`, dan `Sisa Bon Toko` sinkron 100% dengan Sheet 1.
       - Jika `autoSave !== false`, panggil helper `triggerWorkbookDownload(wb, \`Rekap-Akhir-Bulan-${snapshot.fiscalYear}-${mm}.xlsx\`)` yang aman terhadap environment non-browser.
       - Return `wb`.

    AVOID: Menggunakan static `import ExcelJS from 'exceljs'` di top-level agar bundle JS utama halaman admin tidak membengkak; atau memanggil `document.createElement` tanpa guard SSR/Node.
    USE: `const ExcelJS = (await import('exceljs')).default;` dan `autoSave?: boolean` default `true`.
  </action>
  <verify>
    Jalankan `npx tsc --noEmit`.
  </verify>
  <done>
    `src/utils/monthlyClosingExcelExporter.ts` terkompilasi tanpa error dengan dynamic `exceljs` import, 2 sheet lengkap, freeze pane, dan guard download browser.
  </done>
</task>

<task type="auto">
  <name>Create Unit Tests for Multi-Sheet Excel Export in monthlyClosingExcelExporter.test.ts</name>
  <files>
    src/utils/monthlyClosingExcelExporter.test.ts
  </files>
  <action>
    Buat `src/utils/monthlyClosingExcelExporter.test.ts` yang memanggil `exportMonthlyClosingExcel({ ..., autoSave: false })` dan memvalidasi objek `Workbook` hasil ExcelJS secara langsung.

    Steps:
    1. Uji bahwa `wb.worksheets.map(s => s.name)` tepat `['Ringkasan Neraca & SHU', 'Rincian Per Anggota']`.
    2. Periksa Sheet 1 memuat judul periode, `Saldo Kas Akhir Brankas`, `Total Simpanan Anggota`, `SHU / Laba Bersih Sementara` dengan nilai numerik persis sesuai `snapshot`.
    3. Periksa Sheet 2:
       - Memiliki `views[0].state === 'frozen'` dan `ySplit >= 1`.
       - Memuat 13 kolom header yang diharapkan.
       - Baris `RESIGNED` tampil sebagai `'Keluar / Kliring'` dan `ACTIVE` sebagai `'Aktif'`.
       - Baris `TOTAL SELURUH ANGGOTA` merekonsiliasi tepat terhadap `snapshot.savingsPokok`, `savingsWajib`, `savingsBelanja`, `savingsLebaran`, `totalSavingsBalance`, `totalLoanReceivable`, dan `totalStoreCreditReceivable`.
    4. Uji fallback ketika `memberSummaries = []` menghasilkan Sheet 2 yang tetap memiliki header dan baris `TOTAL SELURUH ANGGOTA` bernilai `0`.

    AVOID: Mengandalkan DOM/Blob mock yang rapuh bila `autoSave: false` cukup untuk menguji seluruh isi Workbook.
    USE: Inspeksi sel `ws.getRow(...)` / `ws.eachRow(...)` langsung pada instance `ExcelJS.Workbook`.
  </action>
  <verify>
    Jalankan `npx vitest run src/utils/monthlyClosingExcelExporter.test.ts`.
  </verify>
  <done>
    Seluruh test di `src/utils/monthlyClosingExcelExporter.test.ts` lulus 100%, memvalidasi 2 sheet, frozen pane, format nominal, dan rekonsiliasi `TOTAL SELURUH ANGGOTA`.
  </done>
</task>

## Must-Haves
- [ ] `src/utils/monthlyClosingExcelExporter.ts` menghasilkan workbook 2 sheet (`Ringkasan Neraca & SHU`, `Rincian Per Anggota`) menggunakan dynamic import `exceljs`.
- [ ] Total simpanan, pinjaman, dan bon toko di baris `TOTAL SELURUH ANGGOTA` Sheet 2 cocok 100% dengan Sheet 1.
- [ ] Unit test `src/utils/monthlyClosingExcelExporter.test.ts` lulus 100%.

## Success Criteria
- [ ] `npx tsc --noEmit` exit code 0.
- [ ] `npx vitest run src/utils/monthlyClosingExcelExporter.test.ts` exit code 0.
