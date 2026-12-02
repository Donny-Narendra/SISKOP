---
phase: 99
plan: 1
wave: 1
depends_on: []
files_modified:
  - src/components/compliance/SavingsLedgerMatrixModal.tsx
  - src/components/compliance/SavingsLedgerMatrixModal.test.tsx
autonomous: true
---

# Plan 99.1: Sembunyikan Aksi Cepat Modal, Kunci Checkbox Kosong (Uncheck-Only), dan Perbarui Panduan di Buku Besar Matriks Simpanan

## Objective
Menyeragamkan dan mengamankan alur pencatatan pembayaran simpanan rutin pada `/admin/compliance-matrix` dengan menjadikan tombol hijau **"Centang Semua s/d Bulan Ini"** pada toolbar utama `ComplianceMatrix.tsx` sebagai satu-satunya pintu penambahan setoran rutin baru, sedangkan modal **Buku Besar Matriks Simpanan (Checkbox Grid)** (`src/components/compliance/SavingsLedgerMatrixModal.tsx`) hanya mengizinkan peninjauan per tab (`Simpanan Wajib`, `Simpanan Belanja`, `Simpanan Lebaran`) dan pembatalan (uncheck) setoran yang sudah terbayar.

## Context
- `.gsd/SPEC.md`
- `.gsd/ROADMAP.md`
- `src/pages/admin/ComplianceMatrix.tsx` (toolbar utama tombol **"Centang Semua s/d Bulan Ini"** baris 2168 & render `<SavingsLedgerMatrixModal />` baris 2579 — tetap dipertahankan utuh)
- `src/components/compliance/SavingsLedgerMatrixModal.tsx` (modal **Buku Besar Matriks Simpanan (Checkbox Grid)** — target utama perubahan UI & logic)
- `src/components/compliance/SavingsLedgerMatrixModal.test.tsx` (unit test modal yang perlu diselaraskan dan diperluas)

## Tasks

<task type="auto">
  <name>Hide Modal Quick Action Buttons, Enforce Uncheck-Only Checkboxes, and Update Guidance Copy in SavingsLedgerMatrixModal.tsx</name>
  <files>src/components/compliance/SavingsLedgerMatrixModal.tsx</files>
  <action>
Modifikasi `src/components/compliance/SavingsLedgerMatrixModal.tsx` dengan langkah berikut:
1. **Hapus Bilah Aksi Cepat Massal di Header Tab Modal**:
   - Hapus blok `/* Quick Actions Toolbar */` (sekitar baris 1424–1442) yang merender tombol **"Centang Semua s/d Bulan Ini"** dan **"Batal Centang Semua"** di sisi kanan baris tab (`Simpanan Wajib`, `Simpanan Belanja`, `Simpanan Lebaran`).
   - Pertahankan ketiga tombol tab (`WAJIB`, `BELANJA`, `LEBARAN`) agar tetap berfungsi normal.
   - Bersihkan fungsi/state/import yang tidak lagi terpakai akibat penghapusan tombol tersebut (`handleCheckAllUpToNow`, `handleUncheckAll`, `syncBatchToDatabase`, `handleOpenEvidenceModal`, state `syncing` bila tidak dipakai lagi, serta import unused seperti `CheckSquare`, `Square`, `insertMatrixDepositCashFlowRow`, `recordMatrixCancellationReversalsForTxs`, `syncMatrixDepositsToCashFlow`, `formatCompactRegister`, `generateNextCompactRegister`) agar `npx tsc --noEmit` bebas dari error/warning unused locals.
   - *Catatan*: Jangan menghapus prop `initialEvidenceModalOpen` / `initialSelectedCellForEvidence` pada interface `SavingsLedgerMatrixModalProps` maupun render kondisional modal `evidenceModalOpen` agar kompatibilitas tipe & test lama yang menguji rendering `evidence-modal` via prop tetap aman (atau bila dipertahankan, pastikan tidak ada pemicu dari interaksi checkbox).
2. **Terapkan Aturan Checkbox Satu Arah (`disabled={!isChecked || unchecking}`) untuk Semua Tab Simpanan**:
   - Pada `handleToggleMonth(year, month, key, label)`:
     - Jika `!isCurrentlyChecked`, langsung `return;` (abaikan klik/toggle untuk sel kosong, jangan pernah membuka modal input bukti setoran).
     - Hanya jika `isCurrentlyChecked === true`, panggil `handleOpenUncheckModal(year, month, monthLabel, key)`.
   - Pada elemen `<input type="checkbox">` di dalam loop `timelineMonths.map(...)` (berlaku otomatis untuk tab `WAJIB`, `BELANJA`, dan `LEBARAN`):
     - Tambahkan atribut `disabled={!isChecked || unchecking}`.
     - Perbarui `className`:
       - Saat `!isChecked` (terkunci): gunakan `cursor-not-allowed opacity-50` (tanpa `cursor-pointer hover:scale-110`).
       - Saat `isChecked` (aktif untuk batal bayar): pertahankan `cursor-pointer transition-transform hover:scale-110`.
     - Perbarui atribut `title`:
       - Jika `!isChecked`: `"Penambahan setoran simpanan hanya dapat dilakukan melalui tombol 'Centang Semua s/d Bulan Ini' di halaman utama Matriks Simpanan."`
       - Jika `isPartial`: pertahankan info parsial + petunjuk pembatalan.
       - Jika `isChecked`: `Tercentang (${m.label}). Klik untuk membatalkan setoran.`
   - Pastikan alur `handleConfirmUncheck` tetap langsung menghapus `key` dari `checkedMonths[activeTab]` dan `monthAmounts[activeTab]` serta memanggil `onSuccess?.()` sehingga begitu pembatalan selesai, checkbox bulan tersebut seketika berubah ke `checked = false` dan otomatis menjadi `disabled` tanpa perlu menutup modal.
3. **Perbarui Teks Sub-label & Catatan Kaki Modal**:
   - Ubah teks di bawah `"Setoran Rutin"` (sekitar baris 1601) dari `"Centang jika lunas"` menjadi `"Klik centang untuk batal bayar"`.
   - Ubah teks catatan kaki modal di sebelah kiri tombol **Tutup** (sekitar baris 1729) menjadi:
     `"Checkbox hanya digunakan untuk membatalkan setoran yang sudah tercatat. Untuk menambah setoran simpanan baru, gunakan tombol 'Centang Semua s/d Bulan Ini' di halaman utama Matriks Simpanan."`
4. **Pastikan Toolbar Utama `ComplianceMatrix.tsx` Tetap Utuh**:
   - Verifikasi tombol **"Centang Semua s/d Bulan Ini"** dan modal konfirmasi centang massal pada `src/pages/admin/ComplianceMatrix.tsx` tidak terganggu.
  </action>
  <verify>npx tsc --noEmit</verify>
  <done>
- Tombol "Centang Semua s/d Bulan Ini" dan "Batal Centang Semua" tidak lagi dirender di dalam `SavingsLedgerMatrixModal.tsx`.
- Checkbox dengan `isChecked === false` selalu memiliki `disabled`, kelas `cursor-not-allowed opacity-50`, dan tooltip penjelasan resmi di seluruh tab (`WAJIB`, `BELANJA`, `LEBARAN`).
- Checkbox dengan `isChecked === true` tetap aktif (`disabled={false}`) dan hanya membuka alur pembatalan setoran.
- Sub-label "Klik centang untuk batal bayar" dan catatan kaki baru terpasang.
- `npx tsc --noEmit` lulus dengan exit code 0.
  </done>
</task>

<task type="auto">
  <name>Update Unit Tests for Uncheck-Only Modal Behavior and Run Full Verification Build</name>
  <files>src/components/compliance/SavingsLedgerMatrixModal.test.tsx</files>
  <action>
Perbarui `src/components/compliance/SavingsLedgerMatrixModal.test.tsx`:
1. Sesuaikan test rendering dasar modal (sekitar baris 203–207) yang sebelumnya memeriksa keberadaan tombol aksi cepat agar kini memverifikasi:
   - `expect(html).not.toContain('Centang Semua s/d Bulan Ini')`
   - `expect(html).not.toContain('Batal Centang Semua')`
   - Ketiga tab (`Simpanan Wajib`, `Simpanan Belanja`, `Simpanan Lebaran`) tetap ter-render.
2. Tambahkan test baru yang memverifikasi perilaku inti Phase 99:
   - Checkbox bulan kosong (`checked = false`) pada tab `WAJIB`, `BELANJA`, dan `LEBARAN` memiliki atribut `disabled=""`, kelas `cursor-not-allowed` & `opacity-50`, serta tooltip `"Penambahan setoran simpanan hanya dapat dilakukan melalui tombol 'Centang Semua s/d Bulan Ini' di halaman utama Matriks Simpanan."`.
   - Checkbox bulan terbayar (`checked = true`) TIDAK memiliki atribut `disabled=""` sehingga tetap dapat diklik untuk membatalkan setoran.
   - Teks sub-label `"Klik centang untuk batal bayar"` dan catatan kaki `"Checkbox hanya digunakan untuk membatalkan setoran yang sudah tercatat. Untuk menambah setoran simpanan baru, gunakan tombol 'Centang Semua s/d Bulan Ini' di halaman utama Matriks Simpanan."` muncul di markup modal (dan teks lama `"Centang jika lunas"` tidak lagi muncul).
3. Jalankan suite unit test, pemeriksaan TypeScript, dan build produksi Vite untuk memastikan semua lulus bersih.
  </action>
  <verify>npx vitest run src/components/compliance/SavingsLedgerMatrixModal.test.tsx && npx tsc --noEmit && npm run build</verify>
  <done>
- Seluruh unit test pada `SavingsLedgerMatrixModal.test.tsx` lulus (exit code 0) termasuk assertion baru untuk aksi cepat tersembunyi, checkbox kosong `disabled`, checkbox terbayar aktif, dan teks panduan baru.
- `npx tsc --noEmit` lulus dengan exit code 0.
- `npm run build` lulus dengan exit code 0.
  </done>
</task>

## Success Criteria
- [ ] Bilah aksi cepat **"Centang Semua s/d Bulan Ini"** dan **"Batal Centang Semua"** hilang dari modal **Buku Besar Matriks Simpanan (Checkbox Grid)**, sementara tab `Simpanan Wajib`, `Simpanan Belanja`, dan `Simpanan Lebaran` tetap aktif.
- [ ] Seluruh checkbox kosong (`checked === false`) di ketiga tab terkunci (`disabled`, `cursor-not-allowed opacity-50`) dengan tooltip penjelasan.
- [ ] Checkbox terbayar (`checked === true`) tetap aktif untuk membatalkan setoran dan langsung terkunci (`disabled`) begitu centang dihilangkan.
- [ ] Sub-label `"Klik centang untuk batal bayar"` dan catatan kaki modal baru tampil sesuai spesifikasi.
- [ ] Tombol **"Centang Semua s/d Bulan Ini"** pada toolbar utama `/admin/compliance-matrix` tetap berfungsi normal.
- [ ] Vitest (`SavingsLedgerMatrixModal.test.tsx`), `npx tsc --noEmit`, dan `npm run build` lulus dengan exit code 0.
