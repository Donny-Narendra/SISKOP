---
phase: 98
plan: 3
wave: 3
depends_on:
  - 98-2
files_modified:
  - src/utils/monthlyClosingPdfExporter.ts
  - src/utils/monthlyClosingPdfExporter.test.ts
autonomous: true
gap_closure: false

must_haves:
  truths:
    - "Halaman 1 Berita Acara Rekap Bulanan PDF tetap utuh berorientasi Portrait A4."
    - "Halaman 2 dst. dicetak berorientasi Landscape A4 (doc.addPage('a4', 'landscape')) memuat Lampiran Daftar Rincian Posisi Keuangan per Anggota dengan tepat 11 kolom: No, NRP, Nama Anggota, Status, Simp. Pokok, Simp. Wajib, Simp. Belanja, Simp. Lebaran, Total Simpanan, Sisa Pinjaman, Sisa Bon Toko."
    - "Tabel Lampiran menggunakan showHead: 'everyPage', showFoot: 'lastPage', dan baris TOTAL bold yang penjumlahannya klop 100% dengan nilai Pokok, Wajib, Belanja, Lebaran, Total Simpanan, Sisa Pinjaman, dan Sisa Bon Toko pada Halaman 1."
    - "Footer penomoran halaman 'Halaman X dari Y' membaca pageSize.getWidth() dan pageSize.getHeight() secara dinamis per halaman di dalam loop setPage(p) sehingga footer Portrait maupun Landscape tampil presisi di batas bawah masing-masing halaman."
  artifacts:
    - "src/utils/monthlyClosingPdfExporter.ts"
    - "src/utils/monthlyClosingPdfExporter.test.ts"
---

# Plan 98.3: Lampiran Daftar Rincian Anggota (11 Kolom Landscape) & Footer Dinamis pada PDF Berita Acara Bulanan

## Objective
Memperluas `src/utils/monthlyClosingPdfExporter.ts` agar dokumen `Berita-Acara-Rekap-Bulanan-YYYY-MM.pdf` tetap mempertahankan Halaman 1 dalam format Portrait A4 dan menambahkan Lampiran Halaman 2 dst. dalam format Landscape A4 berisi daftar rincian posisi keuangan per anggota (11 kolom, header berulang di setiap halaman, baris `TOTAL` rekonsiliasi 100% dengan Halaman 1, serta footer `Halaman X dari Y` berdimensi per halaman).

## Context
Load these files for context:
- `.gsd/SPEC.md`
- `.gsd/ROADMAP.md` (`### Phase 98:`)
- `.gsd/phases/98/RESEARCH.md` (Section 4.3: jsPDF & jspdf-autotable Conventions)
- `src/utils/monthlyClosingPdfExporter.ts`
- `src/utils/yearEndClosingPdfExporter.ts` (lines 450-552 for footer & `showHead`/`showFoot` pattern)
- `src/services/monthlyClosingService.ts` (`MonthlyMemberSummaryRow`, `MonthlyClosingSnapshot`, `MonthlyClosingRecord`, `getMonthNameId`)

## Tasks

<task type="auto">
  <name>Add Landscape 11-Column Member Appendix & Per-Page Dynamic Footer to monthlyClosingPdfExporter.ts</name>
  <files>
    src/utils/monthlyClosingPdfExporter.ts
  </files>
  <action>
    Perbarui `src/utils/monthlyClosingPdfExporter.ts` tanpa merusak struktur dan layout Halaman 1 Portrait A4.

    Steps:
    1. Perluas `ExportMonthlyClosingPdfParams` dengan `memberSummaries?: MonthlyMemberSummaryRow[];` (impor tipe `MonthlyMemberSummaryRow` dari `../services/monthlyClosingService`).
    2. Pertahankan seluruh kode Halaman 1 (Portrait A4, Kop Surat, Judul Berita Acara, Tabel I Neraca, Tabel II Kinerja Bulanan vs YTD, Bagian III Catatan Evaluasi, dan Blok Tanda Tangan) tetap identik. (Beri margin bawah `bottom: 16` pada `autoTable` Halaman 1 jika diperlukan agar tidak bertabrakan dengan footer).
    3. Tambahkan Lampiran Halaman 2+ dengan `doc.addPage('a4', 'landscape');`:
       - Hitung ulang `landWidth = doc.internal.pageSize.getWidth()` (~297 mm) dan gunakan margin `landMargin = 12` (usable width = 273 mm).
       - Cetak header lampiran ringkas:
         - Judul bold 10.5pt: `LAMPIRAN: DAFTAR RINCIAN POSISI KEUANGAN PER ANGGOTA`
         - Subjudul 8.5pt: `Periode: ${monthName} ${snapshot.fiscalYear} | Cut-Off: ${snapshot.cutoffDate} | ${namaKoperasi}`
       - Siapkan `rows = memberSummaries ?? snapshot.memberSummaries ?? []`.
       - Hitung total masing-masing dari `rows`: `totPokok`, `totWajib`, `totBelanja`, `totLebaran`, `totSavings`, `totLoan`, `totStoreCredit`.
       - Konfigurasi `autoTable(doc, { ... })`:
         - `head` tepat 11 kolom:
           `[['No', 'NRP', 'Nama Anggota', 'Status', 'Simp. Pokok', 'Simp. Wajib', 'Simp. Belanja', 'Simp. Lebaran', 'Total Simpanan', 'Sisa Pinjaman', 'Sisa Bon Toko']]`
         - `body`: bila `rows.length > 0`, format setiap baris menjadi `[String(idx + 1), row.memberNrp, row.memberName, row.memberStatus === 'RESIGNED' ? 'Keluar' : 'Aktif', formatRp(row.closingPokok), formatRp(row.closingWajib), formatRp(row.closingBelanja), formatRp(row.closingLebaran), formatRp(row.closingSavingsTotal), formatRp(row.closingLoan), formatRp(row.closingStoreCredit)]`; bila `rows.length === 0`, tampilkan satu baris placeholder `{ content: 'Belum ada rincian per anggota pada periode ini.', colSpan: 11, styles: { halign: 'center', fontStyle: 'italic' } }`.
         - `foot`: `[['', '', 'TOTAL', `${rows.length} Angg.`, formatRp(totPokok), formatRp(totWajib), formatRp(totBelanja), formatRp(totLebaran), formatRp(totSavings), formatRp(totLoan), formatRp(totStoreCredit)]]`
         - `showHead: 'everyPage'`, `showFoot: 'lastPage'`, `theme: 'grid'`, `margin: { left: 12, right: 12, top: 16, bottom: 16 }`.
         - `headStyles: { fillColor: [15, 30, 54], textColor: 255, fontSize: 7.5, cellPadding: 1.6, halign: 'center' }`
         - `bodyStyles: { fontSize: 7.2, cellPadding: 1.5 }`
         - `footStyles: { fillColor: [241, 245, 249], textColor: [15, 23, 42], fontStyle: 'bold', fontSize: 7.3, cellPadding: 1.6 }`
         - `columnStyles` berjumlah 273 mm persis:
           - `0: { halign: 'center', cellWidth: 9 }`
           - `1: { cellWidth: 22 }`
           - `2: { cellWidth: 46 }`
           - `3: { halign: 'center', cellWidth: 18 }`
           - `4: { halign: 'right', cellWidth: 24 }`
           - `5: { halign: 'right', cellWidth: 25 }`
           - `6: { halign: 'right', cellWidth: 25 }`
           - `7: { halign: 'right', cellWidth: 25 }`
           - `8: { halign: 'right', cellWidth: 27, fontStyle: 'bold' }`
           - `9: { halign: 'right', cellWidth: 26 }`
           - `10: { halign: 'right', cellWidth: 26 }`
    4. Tambahkan loop footer penomoran halaman `Halaman X dari Y` tepat sebelum blok `if (autoSave)`:
       - Iterasi `p = 1 .. doc.getNumberOfPages()`:
         - Panggil `doc.setPage(p);`
         - Baca dimensi halaman aktif **di dalam loop**: `const pWidth = doc.internal.pageSize.getWidth();` dan `const pHeight = doc.internal.pageSize.getHeight();` dan `const fMargin = pWidth > pHeight ? 12 : margin;`.
         - Gambar garis pembatas tipis di `pHeight - 11`, teks kiri `Berita Acara ${monthName} ${snapshot.fiscalYear} — ${namaKoperasi}` di `pHeight - 7`, dan teks kanan `Halaman ${p} dari ${totalPages}` di `(pWidth - fMargin, pHeight - 7, { align: 'right' })`.
       - Reset `doc.setTextColor(0, 0, 0);`.

    AVOID: Membaca `pageWidth` / `pageHeight` sekali saja di awal fungsi untuk menggambar footer karena Halaman 1 (Portrait, tinggi 297mm) dan Halaman 2+ (Landscape, tinggi 210mm) memiliki tinggi berbeda — membaca di luar loop akan membuat footer Halaman 2 tergambar di luar kertas (`y = 290mm`).
    USE: `doc.internal.pageSize.getWidth()` dan `doc.internal.pageSize.getHeight()` di dalam loop setelah `doc.setPage(p)`.
  </action>
  <verify>
    Jalankan `npx tsc --noEmit`.
  </verify>
  <done>
    `src/utils/monthlyClosingPdfExporter.ts` terkompilasi tanpa error, menjaga Halaman 1 Portrait dan menambahkan Lampiran Landscape 11 kolom dengan `showHead: 'everyPage'`, baris `TOTAL`, dan footer per-halaman dinamis.
  </done>
</task>

<task type="auto">
  <name>Create Unit Tests for Mixed-Orientation PDF & 11-Column Appendix in monthlyClosingPdfExporter.test.ts</name>
  <files>
    src/utils/monthlyClosingPdfExporter.test.ts
  </files>
  <action>
    Buat suite pengujian baru `src/utils/monthlyClosingPdfExporter.test.ts` yang memverifikasi struktur dokumen jsPDF dan konten tabel lampiran secara nyata (menggunakan instance `jsPDF` asli dengan `autoSave: false`, pola yang sama dengan `src/utils/yearEndClosingPdf.test.ts`).

    Steps:
    1. Uji pemanggilan `exportMonthlyClosingPdf` dengan `snapshot`, `record`, dan 45 baris `memberSummaries` (cukup banyak agar tabel lampiran membentang lebih dari 1 halaman Landscape sehingga teruji `showHead: 'everyPage'` dan total halaman >= 3).
    2. Verifikasi orientasi halaman via `doc.internal.pages` / `doc.getPageInfo(p)` atau `pageSize`:
       - Halaman 1 memiliki `width < height` (Portrait A4 ~210×297 mm).
       - Halaman 2 dan 3 memiliki `width > height` (Landscape A4 ~297×210 mm).
    3. Verifikasi isi internal output/PDF (`doc.output()` atau spy pada `autoTable` / `doc.text`) membuktikan:
       - Tepat 11 header kolom (`No`, `NRP`, `Nama Anggota`, `Status`, `Simp. Pokok`, `Simp. Wajib`, `Simp. Belanja`, `Simp. Lebaran`, `Total Simpanan`, `Sisa Pinjaman`, `Sisa Bon Toko`).
       - Baris `TOTAL` memuat total yang sama persis dengan `snapshot.savingsPokok`, `savingsWajib`, `savingsBelanja`, `savingsLebaran`, `totalSavingsBalance`, `totalLoanReceivable`, `totalStoreCreditReceivable`.
       - Setiap halaman memiliki teks footer `Halaman ${p} dari ${totalPages}` pada koordinat `y <= pageHeight` masing-masing halaman (tidak melebihi 210mm pada halaman Landscape!).
    4. Uji edge case `memberSummaries = []` tetap menghasilkan PDF valid tanpa crash.

    AVOID: Hanya mengecek `expect(doc).toBeDefined()` tanpa memverifikasi orientasi campuran, 11 kolom, `TOTAL` rekonsiliasi, dan koordinat `Halaman X dari Y`.
    USE: Spy pada `doc.text` atau inspeksi argumen `jspdf-autotable` / `doc.getNumberOfPages()` & `getPageInfo`.
  </action>
  <verify>
    Jalankan `npx vitest run src/utils/monthlyClosingPdfExporter.test.ts`.
  </verify>
  <done>
    Semua unit test di `src/utils/monthlyClosingPdfExporter.test.ts` lulus 100%, membuktikan Halaman 1 Portrait, Halaman 2+ Landscape 11 kolom, pengulangan header, rekonsiliasi `TOTAL`, dan posisi footer `Halaman X dari Y` pada kedua orientasi.
  </done>
</task>

## Must-Haves
- [ ] Halaman 1 PDF Berita Acara tetap Portrait A4 utuh; Halaman 2+ Landscape A4 menampilkan 11 kolom wajib dengan `showHead: 'everyPage'`, `showFoot: 'lastPage'`, dan baris `TOTAL` klop 100% dengan Halaman 1.
- [ ] Footer `Halaman X dari Y` diposisikan menggunakan dimensi halaman aktif per halaman.
- [ ] Unit tests di `src/utils/monthlyClosingPdfExporter.test.ts` lulus 100%.

## Success Criteria
- [ ] `npx tsc --noEmit` exit code 0.
- [ ] `npx vitest run src/utils/monthlyClosingPdfExporter.test.ts` exit code 0.
