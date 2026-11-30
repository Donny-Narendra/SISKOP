---
phase: 98
plan: 7
wave: 4
depends_on:
  - 98-2
  - 98-3
files_modified:
  - src/services/yearEndClosingService.ts
  - src/services/yearEndClosingService.test.ts
  - src/pages/admin/TutupBuku.tsx
  - src/pages/admin/TutupBuku.test.tsx
autonomous: true
gap_closure: false

must_haves:
  truths:
    - "computeYearEndPreview di yearEndClosingService.ts memeriksa arsip bulan disahkan pada fiscalYear (memilih Desember bila ada, atau bulan disahkan tertinggi), mengambil monthly_member_summaries bulan tersebut, dan memetakan closing_savings_total (Jasa Modal) serta ytd_shopping + ytd_loan_margin (Jasa Usaha) khusus untuk anggota berstatus ACTIVE."
    - "Bila belum ada snapshot monthly_member_summaries pada fiscalYear (atau tabel/mock tidak tersedia), computeYearEndPreview fallback penuh ke kalkulasi live eksisting tanpa regresi."
    - "TutupBuku.tsx menampilkan badge asal snapshot basis pembagian SHU anggota (mis. Snapshot Desember 2026 vs Snapshot Parsial Oktober 2026 vs Kalkulasi Live) dan pemanggil PDF handleDownloadMonthlyArchivePdf meneruskan memberSummaries ke exportMonthlyClosingPdf."
  artifacts:
    - "src/services/yearEndClosingService.ts"
    - "src/services/yearEndClosingService.test.ts"
    - "src/pages/admin/TutupBuku.tsx"
    - "src/pages/admin/TutupBuku.test.tsx"
---

# Plan 98.7: Integrasi Snapshot `monthly_member_summaries` & Lampiran PDF di `/admin/tutup-buku` (`yearEndClosingService` & `TutupBuku`)

## Objective
Menghubungkan `/admin/tutup-buku` (`src/services/yearEndClosingService.ts` dan `src/pages/admin/TutupBuku.tsx`) agar perhitungan kontribusi SHU RAT anggota (*Jasa Modal* dari `closing_savings_total` dan *Jasa Usaha* dari `ytd_shopping + ytd_loan_margin`) memanfaatkan arsip `monthly_member_summaries` bulan tutup terakhir pada tahun buku tersebut (dengan badge keterangan bulan snapshot yang jelas dan fallback live tanpa regresi), sekaligus memperbarui pemanggil ke-3 `exportMonthlyClosingPdf` di `TutupBuku.tsx` agar ikut menyertakan lampiran anggota Halaman 2+.

## Context
Load these files for context:
- `.gsd/SPEC.md`
- `.gsd/ROADMAP.md` (`### Phase 98:`)
- `.gsd/phases/98/RESEARCH.md` (Section 6: `TutupBuku` & `yearEndClosingService` Integration)
- `src/services/yearEndClosingService.ts` (lines 110-145, 929-1449)
- `src/services/yearEndClosingService.test.ts` (lines 201-374)
- `src/pages/admin/TutupBuku.tsx` (lines 254-305, 1510-1547)
- `src/pages/admin/TutupBuku.test.tsx` (lines 189-260)
- `src/services/monthlyClosingService.ts` (`getMonthlyClosingsByYear`, `getMonthlyMemberSummaries`, `getMonthNameId`, `toMonthlyMemberSummaryRow`)

## Tasks

<task type="auto">
  <name>Source Member Jasa Modal & Jasa Usaha from Latest Approved monthly_member_summaries in yearEndClosingService.ts</name>
  <files>
    src/services/yearEndClosingService.ts
  </files>
  <action>
    Perbarui `src/services/yearEndClosingService.ts` pada interface `YearEndClosingPreview` dan fungsi `computeYearEndPreview`.

    Steps:
    1. Impor helper aman dari `./monthlyClosingService`:
       `getMonthlyClosingsByYear`, `getMonthlyMemberSummaries` (perhatikan bahwa kedua fungsi tersebut sudah memakai `fetchAllPaginatedSafe` dan mengembalikan `[]` jika tabel/mock kosong).
    2. Perluas `YearEndClosingPreview` (sekitar baris 110-143) dengan properti opsional:
       ```ts
       memberSnapshotSource?: {
         source: 'monthly_member_summaries' | 'live_recalculation';
         fiscalYear?: number;
         periodMonth?: number;
         cutoffDate?: string;
       };
       ```
       (Bersifat opsional agar seluruh fixture di `TutupBuku.test.tsx` & `yearEndClosingPdf.test.ts` tidak rusak).
    3. Dalam `computeYearEndPreview(fiscalYear, settingsInput?)` (ketika `!existingClosing`, tepat sebelum menyusun `memberInputs` sekitar baris 1387-1403):
       - Muat `yearlyClosings = await getMonthlyClosingsByYear(fiscalYear)` (dalam `try/catch` yang aman jika mock mengembalikan error/undefined).
       - Pilih bulan referensi: prioritas `period_month === 12` jika ada, else bulan tertinggi dari `yearlyClosings`.
       - Bila `refClosing` ditemukan, muat `memberSnapshots = await getMonthlyMemberSummaries(fiscalYear, refClosing.period_month)`.
       - Saring `activeSnapshots = memberSnapshots.filter((r) => r.member_status === 'ACTIVE')` — anggota `RESIGNED` TIDAK boleh menerima pembagian SHU RAT!
       - Bila `activeSnapshots.length > 0`:
         - Bangun peta metadata anggota dari `anggotaRows` (`Map<string, any>`) untuk mengambil `tanggal_lahir` dan memastikan apabila status terkini di `anggota` masih tercatat (kecualikan hanya jika tidak ditemukan/sudah bukan aktif jika perlu — namun tetap patuhi `r.member_status === 'ACTIVE'` sebagai status cut-off snapshot, kecuali bila `anggotaRows` memuat member dengan `isResignedMemberRecord(m)` untuk tahun buku berjalan? Tidak — bila sudah disahkan Desember/bulan terakhir, `r.member_status === 'ACTIVE'` adalah sumber kebenaran snapshot; namun bila `anggotaMap.get(r.member_id)` memiliki `isResignedMemberRecord`, pertimbangkan apakah dia resign sebelum/sesudah cut-off: jika `refClosing.period_month === 12` semua sudah final; untuk keamanan gunakan `activeMemberIds.size > 0 ? activeMemberIds.has(r.member_id) : true` hanya jika `anggotaRows.length > 0` agar konsisten dengan test!). Tunggu: cek lagi — jika semua member di snapshot adalah `ACTIVE` pada bulan snapshot dan belum ada yang keluar setelah bulan tersebut, `activeMemberIds.has(r.member_id)` identik; jika ada anggota baru yang resign setelah bulan parsial `M < 12`, mengecualikan mereka atau mengikuti `r.member_status === 'ACTIVE'`? Gunakan `r.member_status === 'ACTIVE' && (anggotaRows.length === 0 || activeMemberIds.has(r.member_id))` supaya anggota yang sudah resign sebelum RAT tidak ikut menerima pembagian SHU RAT dan konsisten dengan filter anggota aktif di atas!
         - Petakan tiap baris snapshot ke `MemberContributionInput`:
           - `totalSavingsContribution = Math.max(0, Math.round(Number(r.closing_savings_total || 0)))` (Jasa Modal)
           - `totalTransactionContribution = Math.max(0, Math.round(Number(r.ytd_shopping || 0) + Number(r.ytd_loan_margin || 0)))` (Jasa Usaha sesuai `ROADMAP.md:1741`)
           - `nrp`: `r.member_nrp || anggotaMap.get(r.member_id)?.nrp || ''`
           - `nama`: `r.member_name || anggotaMap.get(r.member_id)?.nama || ''`
           - `tanggal_lahir`: `anggotaMap.get(r.member_id)?.tanggal_lahir ?? null`
         - Set `memberSnapshotSource = { source: 'monthly_member_summaries', fiscalYear, periodMonth: refClosing.period_month, cutoffDate: refClosing.cutoff_date }`.
       - Bila `activeSnapshots.length === 0`:
         - Gunakan `memberInputs` hasil kalkulasi live eksisting (baris 1388-1402) tanpa perubahan apa pun, dan set `memberSnapshotSource = { source: 'live_recalculation' }`.

    AVOID: Mengubah logika fallback kalkulasi live saat `monthly_member_summaries` kosong (karena seluruh test existing `yearEndClosingService.test.ts` mengharapkan hasil kalkulasi live identik saat tabel snapshot kosong).
    USE: `getMonthlyClosingsByYear` + `getMonthlyMemberSummaries` dengan fallback mulus ke `live_recalculation`.
  </action>
  <verify>
    Jalankan `npx tsc --noEmit && npx vitest run src/services/yearEndClosingService.test.ts`.
  </verify>
  <done>
    `computeYearEndPreview` memprioritaskan `monthly_member_summaries` bulan tutup terakhir tahun buku (`closing_savings_total` & `ytd_shopping + ytd_loan_margin`) bagi anggota aktif, serta fallback mulus ke kalkulasi live bila snapshot belum ada.
  </done>
</task>

<task type="auto">
  <name>Show Snapshot Source Badge & Forward memberSummaries in TutupBuku.tsx PDF Archive Export</name>
  <files>
    src/pages/admin/TutupBuku.tsx
  </files>
  <action>
    Perbarui `src/pages/admin/TutupBuku.tsx` untuk menampilkan badge asal data SHU anggota dan memastikan pemanggil PDF arsip bulanan meneruskan `memberSummaries`.

    Steps:
    1. Impor `buildSnapshotFromClosingRecord`, `getMonthlyMemberSummaries`, dan `toMonthlyMemberSummaryRow` dari `../../services/monthlyClosingService`.
    2. Ekstrak helper yang diekspor `exportMonthlyArchiveRowPdf(rec: MonthlyClosingRecord, profileOverride?: Partial<KoperasiProfile>)` (lalu panggil dari `handleDownloadMonthlyArchivePdf` di baris 281-304):
       - Muat secara paralel `[profile, snapshot, archivedRows]` di mana `archivedRows = await getMonthlyMemberSummaries(rec.fiscal_year, rec.period_month).catch(() => [])`.
       - Bila `archivedRows.length > 0 && rec.ytd_revenue !== undefined`, bangun `memberSummaries = archivedRows.map(toMonthlyMemberSummaryRow)` dan `pdfSnapshot = buildSnapshotFromClosingRecord(rec, memberSummaries)` agar Halaman 1 dan Halaman 2+ seratus persen mencerminkan arsip tersimpan; bila arsip member kosong atau `rec` arsip legacy (`rec.ytd_revenue === undefined`), gunakan `pdfSnapshot = snapshot` dan `memberSummaries = archivedRows.length > 0 ? archivedRows.map(toMonthlyMemberSummaryRow) : snapshot.memberSummaries ?? []`.
       - Panggil `exportMonthlyClosingPdf({ snapshot: pdfSnapshot, record: rec, memberSummaries, profile: profileOverride ?? profile, autoSave: true })`.
    3. Pada header seksi `Rincian Pembagian SHU per Anggota Aktif` (sekitar baris 1516-1525):
       - Baca `preview.memberSnapshotSource`.
       - Bila `memberSnapshotSource?.source === 'monthly_member_summaries' && memberSnapshotSource.periodMonth`:
         - Tampilkan badge informatif (warna emerald jika `periodMonth === 12`, warna amber jika `periodMonth < 12`):
           `Basis SHU: Snapshot ${getMonthNameId(memberSnapshotSource.periodMonth)} ${memberSnapshotSource.fiscalYear ?? fiscalYear}${memberSnapshotSource.periodMonth < 12 ? ' (Parsial — Desember belum disahkan)' : ' (Final)'}`.
       - Bila `memberSnapshotSource?.source === 'live_recalculation'`:
         - Tampilkan badge slate netral `Basis SHU: Kalkulasi Live (Belum ada arsip bulanan)`.

    AVOID: Membiarkan `handleDownloadMonthlyArchivePdf` memanggil `exportMonthlyClosingPdf` tanpa `memberSummaries`, karena itu adalah pemanggil ke-3 yang wajib mencetak Lampiran Halaman 2+.
    USE: `getMonthlyMemberSummaries` dengan fallback `snapshot.memberSummaries ?? []` dan badge status yang membedakan snapshot Desember (final) vs parsial (`M < 12`).
  </action>
  <verify>
    Jalankan `npx tsc --noEmit && npx vitest run src/pages/admin/TutupBuku.test.tsx`.
  </verify>
  <done>
    `TutupBuku.tsx` menampilkan badge basis snapshot SHU anggota dan tombol Unduh PDF Arsip Bulanan menyertakan `memberSummaries` ke `exportMonthlyClosingPdf`.
  </done>
</task>

<task type="auto">
  <name>Add Regression Tests & Run Full Phase 98 Verification Suite</name>
  <files>
    src/services/yearEndClosingService.test.ts
    src/pages/admin/TutupBuku.test.tsx
  </files>
  <action>
    Tambahkan unit test di `src/services/yearEndClosingService.test.ts` dan `src/pages/admin/TutupBuku.test.tsx`, lalu jalankan verifikasi menyeluruh seluruh modul Phase 98.

    Steps:
    1. Di `src/services/yearEndClosingService.test.ts`:
       - Tambahkan test: ketika `monthly_closings` memiliki bulan `10` dan `12` disahkan serta `monthly_member_summaries` bulan `12` memiliki baris `ACTIVE` dan `RESIGNED`, `computeYearEndPreview(2026)` memilih bulan `12`, mengecualikan `RESIGNED`, menetapkan `totalSavingsContribution = closing_savings_total` dan `totalTransactionContribution = ytd_shopping + ytd_loan_margin`, serta mengisi `memberSnapshotSource.periodMonth === 12`.
       - Tambahkan test: ketika `monthly_closings` hanya sampai bulan `10` (parsial), `computeYearEndPreview(2026)` memakai snapshot bulan `10` dan melaporkan `memberSnapshotSource.periodMonth === 10`.
    2. Di `src/pages/admin/TutupBuku.test.tsx`:
       - Tambahkan test render `TutupBuku` untuk `memberSnapshotSource` final (Desember) dan parsial (Oktober) guna memastikan badge `Basis SHU: Snapshot ...` muncul akurat.
       - Tambahkan test unit untuk helper `exportMonthlyArchiveRowPdf` memverifikasi pemanggilan `getMonthlyMemberSummaries` dan penerusan `memberSummaries` ke `exportMonthlyClosingPdf`.
    3. Jalankan full verification check:
       - `npx vitest run` (atau minimal seluruh suite Phase 98 + existing tests)
       - `npx tsc --noEmit`
       - `npm run build`

    AVOID: Menandai selesai hanya dari tes parsial tanpa menjalankan `npx tsc --noEmit` dan `npm run build`.
    USE: Full Vitest run + TypeScript typecheck + Vite production build.
  </action>
  <verify>
    Jalankan `npx vitest run src/services/yearEndClosingService.test.ts src/pages/admin/TutupBuku.test.tsx src/utils/yearEndClosingPdf.test.ts && npx tsc --noEmit && npm run build`.
  </verify>
  <done>
    Seluruh unit test `yearEndClosingService.test.ts`, `TutupBuku.test.tsx`, `yearEndClosingPdf.test.ts`, typecheck `tsc --noEmit`, dan production build `npm run build` lulus 100% (exit code 0).
  </done>
</task>

## Must-Haves
- [ ] `computeYearEndPreview` memprioritaskan `monthly_member_summaries` bulan disahkan terakhir (`closing_savings_total` untuk Jasa Modal, `ytd_shopping + ytd_loan_margin` untuk Jasa Usaha, khusus `ACTIVE`) dengan fallback mulus ke kalkulasi live.
- [ ] `TutupBuku.tsx` menampilkan badge sumber snapshot SHU (Final vs Parsial vs Live) dan `handleDownloadMonthlyArchivePdf` meneruskan `memberSummaries` ke `exportMonthlyClosingPdf`.
- [ ] Seluruh unit test, `npx tsc --noEmit`, dan `npm run build` lulus dengan exit code 0.

## Success Criteria
- [ ] `npx vitest run src/services/yearEndClosingService.test.ts src/pages/admin/TutupBuku.test.tsx src/utils/yearEndClosingPdf.test.ts` exit code 0.
- [ ] `npx tsc --noEmit` exit code 0.
- [ ] `npm run build` exit code 0.
