---
milestone: SIMKOP v1.0
version: 1.0.0
updated: 2026-10-30T20:50:00+07:00
---

# Roadmap

> **Current Phase:** 86 — Dinamisasi Dropdown Filter Jenis Simpanan dari Master Database Supabase pada Laporan Penarikan
> **Status:** ✅ Complete

## Must-Haves (from SPEC)

- [ ] 2-role system (admin, operator) with dynamic restrictions via `user_restrictions`
- [ ] Pinjaman 0% bunga — tanpa kalkulator flat/anuitas
- [ ] Kasir dengan fitur pending transaksi (`parked_notes`)
- [ ] Pencatatan restock dengan nomor faktur supplier
- [ ] UI mengikuti Stitch design tokens (SIMKOP Design System)

## Explicit Exclusions

- ❌ Modul Akuntansi SAK / SAK-ETAP / SAK-EP
- ❌ Kalkulator bunga pinjaman (flat / anuitas / efektif)
- ❌ Auto-journaling / Chart of Accounts / Buku Besar
- ❌ Kalkulasi SHU otomatis
- ❌ Portal mandiri anggota (mobile web view) — deferred
- ❌ Payment gateway bank integration — deferred
- ❌ Multi-role kompleks (pengurus, pengawas, manajer logistik) — cukup admin & operator

---

## Phases

### Phase 1: Project Foundation & Design System
**Status:** ✅ Complete
**Objective:** Membangun fondasi teknis aplikasi — inisialisasi project web app, implementasi design system dari Stitch tokens, dan struktur folder komponen.

**Plans:**
- [x] Plan 1.1: Inisialisasi project (Vite + React/vanilla), konfigurasi build tools
- [x] Plan 1.2: Implementasi CSS design system dari Stitch tokens (warna, tipografi, spacing, elevation, shapes, komponen dasar)
- [x] Plan 1.3: Buat layout shell — sidebar navigation (280px rail), responsive breakpoints (desktop/tablet/mobile), dan app skeleton

**Deliverables:**
- App skeleton berjalan di `localhost` dengan design system terpasang
- Sidebar navigasi responsif dengan placeholder menu items
- Semua design tokens tersedia sebagai CSS custom properties

---

### Phase 2: Autentikasi & Manajemen User
**Status:** 🔄 In Progress
**Objective:** Implementasi login, registrasi, dan sistem role/permission berdasarkan skema Supabase (`admin`, `operator`, `user_restrictions`).
**Depends on:** Phase 1

**Plans:**
- [x] Plan 2.1: Halaman Login — port dari Stitch "Login SIM Koperasi" screen, integrasi Supabase Auth
- [x] Plan 2.2: Registrasi user baru (admin-only action) dengan pemilihan role (admin/operator)
- [x] Plan 2.3: Middleware auth guard + dynamic restriction engine dari tabel `user_restrictions` (partial implementation via ProtectedRoute)
- [x] Plan 2.4: Halaman manajemen user — CRUD user, assign role, kelola restrictions

**Deliverables:**
- Login/logout fungsional dengan Supabase
- Role-based route protection (admin vs operator)
- Admin dapat membuat user baru dan mengatur pembatasan dinamis

---

### Phase 3: Modul Kasir (POS) & Parked Notes
**Status:** ✅ Complete
**Objective:** Membangun antarmuka Point of Sale (kasir) dengan fitur pending transaksi (`parked_notes`), pembayaran tunai, dan cetak struk.
**Depends on:** Phase 2

**Plans:**
- [x] Plan 3.1: Layout POS — split-screen (katalog produk kiri, keranjang/checkout kanan), barcode input field
- [x] Plan 3.2: Keranjang belanja — tambah/hapus item, edit qty, kalkulasi subtotal/total (tabular numerics)
- [x] Plan 3.3: Fitur Parked Notes — park transaksi sementara, list parked notes, resume transaksi
- [x] Plan 3.4: Proses checkout — pembayaran tunai, kalkulasi kembalian, simpan transaksi ke Supabase
- [x] Plan 3.5: Cetak struk (thermal print layout / PDF receipt)

**Deliverables:**
- Kasir dapat memproses transaksi end-to-end
- Transaksi dapat di-park dan di-resume
- Struk transaksi dapat dicetak/diunduh

---

### Phase 4: Modul Pinjaman (0% Bunga) & Simpanan
**Status:** ✅ Complete
**Objective:** Mengelola simpanan anggota dan pinjaman tanpa bunga — pengajuan, persetujuan, jadwal angsuran, dan monitoring pelunasan.
**Depends on:** Phase 2

**Plans:**
- [ ] Plan 4.1: Dashboard simpanan anggota — Simpanan Pokok, Simpanan Wajib, saldo (read-only untuk operator)
- [ ] Plan 4.2: Pengajuan pinjaman baru — form sederhana (jumlah pinjaman, tenor cicilan), tanpa bunga
- [ ] Plan 4.3: Approval workflow — admin menyetujui/menolak pengajuan pinjaman
- [ ] Plan 4.4: Jadwal angsuran & pencatatan pembayaran cicilan — tracking pelunasan per periode
- [ ] Plan 4.5: Status badges (Lunas / Berjalan / Jatuh Tempo) menggunakan Stitch chip components

**Deliverables:**
- Anggota terdaftar dengan saldo simpanan
- Pinjaman 0% dapat diajukan, disetujui, dan dilunasi secara bertahap
- Status pinjaman terpantau dengan visual badges

---

### Phase 5: Modul Inventori, Restock & Dashboard
**Status:** ✅ Complete
**Objective:** Manajemen stok barang, pencatatan restock dengan nomor faktur supplier, dan dashboard ringkasan operasional.
**Depends on:** Phase 3

**Plans:**
- [x] Plan 5.1: Katalog produk — CRUD produk (nama, barcode/SKU, harga jual, stok saat ini)
- [x] Plan 5.2: Pencatatan restock — form input (produk, qty, harga beli, **nomor faktur supplier**, tanggal)
- [x] Plan 5.3: Kartu stok & riwayat pergerakan stok per produk
- [x] Plan 5.4: Peringatan stok minimum (low stock alert)
- [x] Plan 5.5: Dashboard operasional — ringkasan penjualan hari ini, total pinjaman aktif, stok kritis, parked notes count

**Deliverables:**
- Produk terdaftar dengan stok real-time
- Setiap restock tercatat dengan nomor faktur supplier
- Dashboard memberikan overview operasional harian

### Phase 6: Manajemen Anggota Koperasi
**Status:** ✅ Complete
**Objective:** Mengelola data induk anggota koperasi (CRUD Anggota).
**Depends on:** Phase 2

**Plans:**
- [x] Plan 6.1: Service functions CRUD Anggota
- [x] Plan 6.2: UI Tabel & Routing
- [x] Plan 6.3: UI Modal Form CRUD Anggota

**Deliverables:**
- Halaman Manajemen Anggota berfungsi penuh untuk Tambah, Edit, Hapus, dan Lihat daftar anggota.

---

### Phase 7: Backup Database
**Status**: ✅ Complete
**Objective**: Menambahkan fungsi export data ke format Excel dan PDF.
**Depends on**: Phase 6

**Tasks**:
- [x] Plan 7.1: Master Data Export (Anggota & Produk)
- [x] Plan 7.2: Export Transaksi dan Pinjaman (Excel & PDF)

**Verification**:
- [x] Tombol export (Excel/PDF) tersedia di modul Pinjaman, Riwayat Transaksi, Anggota, Produk.
- [x] Data yang diexport mencerminkan data aktual di tabel antarmuka.

---

### Phase 8: Konfigurasi & Fleksibilitas Simpan Pinjam Dinamis
**Status**: ✅ Complete
**Objective**: Memungkinkan pembuatan jenis simpanan dan pinjaman secara dinamis dengan persyaratannya masing-masing, mendukung pembayaran cicilan parsial, dan melacak status pelunasan komitmen bulanan.
**Depends on**: Phase 4, Phase 7

**Plans**:
- [x] Plan 8.1: Migrasi skema database & update service layer ke tabel bahasa Inggris (`deposit_types`, `loans`, dll).
- [x] Plan 8.2: Modul Admin - CRUD Jenis Simpanan (`deposit_types`) & Jenis Pinjaman (`loan_types`).
- [x] Plan 8.3: Refaktor UI Simpanan - Mendukung multiple jenis simpanan per anggota & pembayaran parsial per bulan.
- [x] Plan 8.4: Refaktor UI Pinjaman - Mendukung multiple jenis pinjaman, tenor dinamis, & cicilan angsuran parsial per bulan.
- [x] Plan 8.5: Dashboard Analytics - Menampilkan tracking status komitmen bulanan (Lunas / Belum Lunas).

---

### Phase 9: Modul Pinjaman Komprehensif (THP & FIFO)
**Status**: ⬜ Not Started
**Objective**: Implementasi siklus pinjaman lengkap dengan validasi THP (Take Home Pay), penjadwalan angsuran otomatis (loan_schedules), dan sistem pembayaran fleksibel menggunakan logika alokasi FIFO.
**Depends on**: Phase 8

**Plans**:
- [x] Plan 9.1: Database Schema & Migrations — `loans`, `loan_schedules`, `loan_repayments`.
- [x] Plan 9.2: Service Layer (THP Validation & Submission) — Validasi Sisa THP >= 1.500.000 dan pengajuan pinjaman.
- [x] Plan 9.3: Service Layer (Approval & Scheduling) — Auto-generate `n` baris jadwal angsuran berdasarkan tenor saat disetujui.
- [x] Plan 9.4: Service Layer (Payment Handler & FIFO) — Logika pembayaran dengan alokasi FIFO, penanganan overpayment, dan pelunasan awal.
- [x] Plan 9.5: Unit & Integration Testing — Skenario THP tidak cukup, bayar parsial, overpayment, dan full payoff.
- [x] Plan 9.6: Frontend UI (Pengajuan Pinjaman) — Form pengajuan pinjaman dengan kalkulator validasi THP real-time.
- [x] Plan 9.7: Frontend UI (Approval & Detail) — Layar persetujuan admin dan detail pinjaman dengan histori angsuran/FIFO payment modal.

---

### Phase 10: Export Template and Salary-Account Reconciliation Import
**Status**: ✅ Complete
**Objective**: Implementasi sistem rekonsiliasi gaji dan rekening anggota via upload/download template Excel.
**Depends on**: Phase 9

**Plans**:
- [x] Plan 10.1: (Wave 1) Database schema adjustment & audit log table
- [x] Plan 10.2: (Wave 1) Export template xlsx service & endpoint
- [x] Plan 10.3: (Wave 2) Upload parser with instant file deletion and staging classifier
- [x] Plan 10.4: (Wave 2) Batch reconciliation confirmation handler with DB Transaction

---

### Phase 11: Buku Pembantu & Kliring Penyelesaian Hak-Kewajiban Anggota Keluar
**Status**: ✅ Complete
**Objective**: Mengimplementasikan fitur Member Settlement & Clearance untuk menghitung hak bersih simpanan vs kewajiban sisa pinjaman saat anggota mengundurkan diri.
**Depends on**: Phase 8, Phase 9

**Plans**:
- [x] Plan 11.1: (Wave 1) Create Settlement Service & SQL Aggregation Queries
- [x] Plan 11.2: (Wave 2) Build Member Settlement Ledger Page and Cards
- [x] Plan 11.3: (Wave 3) Add Printable Clearance Sheet and Finalize Action

---

### Phase 12: Member Resignation Settlement Actions (Instant Payoff & Debtor Transition)
**Status**: ✅ Complete
**Objective**: Mengimplementasikan alur interaktif tombol "Proses Pengunduran Diri" dengan opsi pelunasan seketika atau transisi ke piutang eks-anggota jika terjadi defisit.
**Depends on**: Phase 11

**Plans**:
- [x] Plan 12.1: (Wave 1) Migration & Settlement Execution Service
- [x] Plan 12.2: (Wave 2) Build Clearance Action Modal & Wire Button
- [x] Plan 12.3: (Wave 2) Auto-Detection for Final Resignation Approval

---

### Phase 13: Refactoring Modul Kasir (POS) SIMKOP Enterprise
**Status**: ✅ Complete
**Objective**: Keyboard-First POS, Multi-Device Scanner Support (Camera/Bluetooth/Keyboard), and Stateless Receipt Delivery
**Depends on**: Phase 3

**Plans**:
- [x] Plan 13.1: (Wave 1) Generate POS Layout & Modals using Stitch MCP
- [x] Plan 13.2: (Wave 1) Implement Keyboard Navigation & Autocomplete Selection
- [x] Plan 13.3: (Wave 2) Quantity Autofocus Modal with Strict Keyboard Escape/Enter
- [x] Plan 13.4: (Wave 2) Mobile HTML5 Camera Barcode Scanner Modal
- [x] Plan 13.5: (Wave 3) Stateless Receipt Handlers (Direct Thermal, WA Link, Client PDF)

---

### Phase 14: Product Categories Excel Template Export and Batch Import
**Status**: ✅ Complete
**Objective**: Export Template Excel (.xlsx) Kategori & Import Batch Kategori Produk ke public.product_categories
**Depends on**: Phase 1

**Plans**:
- [x] Plan 14.1: (Wave 1) Template Export & Stateless Upload Parser Logic
- [x] Plan 14.2: (Wave 2) Category Management UI Action Buttons and Confirmation Modal

---

### Phase 15: Product Catalog Excel Template Export and Batch Import
**Status**: ✅ Complete
**Objective**: Export Template Excel (.xlsx) Produk & Batch Import Katalog Produk ke public.products dengan Auto-Category Matching
**Depends on**: Phase 1, Phase 5

**Plans**:
- [x] Plan 15.1: (Wave 1) Template Export & Stateless Upload Parser Logic for Products
- [x] Plan 15.2: (Wave 2) Product Catalog UI Action Buttons and Confirmation Modal

---

### Phase 16: Dashboard Laporan Keuangan Terpadu
**Status**: ✅ Complete
**Objective**: Membangun modul `/admin/laporan-keuangan` — Dashboard Keuangan Terpadu dengan dua tab: (1) Laporan Arus Kas Komprehensif (Cash Flow Statement) dan (2) Estimasi SHU Berjalan (Projected Net Operating Surplus) — terintegrasi dengan Stitch MCP untuk UI generation dan Supabase untuk agregasi data real-time.
**Depends on**: Phase 5, Phase 8, Phase 9

**Plans**:
- [x] Plan 16.1: (Wave 1) Generate Financial Reports Dashboard UI via Stitch MCP — breadcrumb, date range toolbar, tab switcher, metric cards, tabel arus kas, waterfall SHU cards, widget alokasi RAT.
- [x] Plan 16.2: (Wave 2) Build Cashflow & SHU Aggregation Service Layer — Supabase queries untuk `/api/reports/cash-flow` dan `/api/reports/shu-estimation` dengan formula HPP (SUM qty × buy_price), laba kotor, dan estimasi SHU bersih.
- [x] Plan 16.3: (Wave 3) Connect UI State, Sidebar Navigation & Export Handlers — reaktivitas filter tanggal, sidebar link, export Excel (.xlsx via exceljs), dan cetak PDF client-side.

**Verification**:
- Buka `/admin/laporan-keuangan`, ganti filter tanggal → data metric cards dan tabel reload otomatis.
- Switch antar tab Arus Kas ↔ Estimasi SHU tanpa error.
- Tombol Export Excel mengunduh file `.xlsx` dengan angka yang sinkron dengan tampilan.
- Kalkulasi HPP, Laba Kotor, dan Estimasi SHU sesuai formula business rules.

---

### Phase 17: Dashboard Laporan Retail & Inventori POS
**Status**: ✅ Complete
**Objective**: Mengimplementasikan modul `/admin/laporan-retail` — Laporan Penjualan (Tutup Kasir Harian), Produk Terlaris & Margin Laba, serta Status Stok & Valuasi Inventori.
**Depends on**: Phase 16

**Plans**:
- [x] Plan 17.1: (Wave 1) Generate Retail & Inventory Reports Dashboard with Stitch MCP
- [x] Plan 17.2: (Wave 2) Build Endpoints for End-of-Day, Fast-Moving Margin, and Stock Valuation
- [x] Plan 17.3: (Wave 3) Wire Frontend State, Sidebar Navigation, and Stateless Exporter

**Verification**:
- Pastikan antarmuka ter-generate rapi dengan Tailwind CSS.
- Verifikasi pemisahan pembayaran tunai/deposit/bon dan kalkulasi akurat via API.
- Buka `/admin/laporan-retail`, verifikasi tabel inventori dan export Excel bekerja di sisi klien.

---

### Phase 18: Refactor Native Browser Dialogs to React Modal & Toast System
**Status**: ✅ Complete
**Objective**: Memigrasikan seluruh pemanggilan browser alerts (window.alert, alert), konfirmasi (window.confirm, confirm), dan prompt dari aplikasi ke sistem React Feedback Modal dan Toast terpadu yang aman dari pemblokiran browser.
**Depends on**: Phase 17

**Plans**:
- [x] Plan 18.1: (Wave 1) Global Feedback UI Infrastructure (Toast & Confirm Modal System)
- [x] Plan 18.2: (Wave 2) Refactor Native Browser Dialogs in Admin Module Pages
- [x] Plan 18.3: (Wave 2) Refactor POS Module & Standalone Utilities Dialogs

**Verification**:
- FeedbackProvider terpasang dan dapat diakses dari seluruh route/komponen.
- 0 instance alert(, confirm(, atau prompt( di codebase src/.
- npm run build sukses dan unit tests lulus tanpa regresi.

---

### Phase 19: Implementasi Fitur Download PDF Struk Transaksi POS
**Status**: ✅ Complete
**Objective**: Mengaktifkan fungsi download PDF struk kasir client-side dengan format ukuran struk thermal POS (80mm) menggunakan jsPDF, menggantikan pesan toast placeholder di ReceiptModal dan mengintegrasikan nomor transaksi serta detail pembayaran.
**Depends on**: Phase 18

**Plans**:
- [x] Plan 19.1: Implementasi Engine Generator PDF Struk POS & Integrasi Modal Kasir

**Verification**:
- Tombol "Download PDF" pada modal struk memicu download file PDF struk thermal (80mm).
- Struk PDF memuat data transaksi lengkap: identitas koperasi, no invoice, kasir/anggota, rincian barang, total, metode split payment, dan kembalian.
- Build TypeScript dan unit test lulus tanpa error.

---

### Phase 20: Manajemen Profil Koperasi & Konfigurasi Header Struk POS
**Status**: ✅ Complete
**Objective**: Membangun modul manajemen profil koperasi di dashboard admin dan mengintegrasikan profil dinamis ke seluruh output struk POS (modal tampilan thermal, download PDF, dan WhatsApp). Memperbaiki layout bug penumpukan teks pada header PDF dan tampilan struk kasir saat alamat panjang.
**Depends on**: Phase 19

**Plans**:
- [x] Plan 20.1: Manajemen Profil Koperasi & Konfigurasi Header Struk POS

**Verification**:
- Tersedia migrasi SQL `017_create_app_settings.sql` dengan constraint single row dan RLS.
- Admin dapat mengubah nama, alamat, telp, terminal, dan footer di `/admin/pengaturan`.
- Live preview mini struk merespons ketikan form pengaturan secara real-time.
- Tampilan struk kasir, PDF download, dan WhatsApp sharing menggunakan data profil koperasi yang disimpan di database.
- Bug teks menabrak/tumpang tindih pada alamat & telepon struk thermal/PDF teratasi sepenuhnya.
- Build TypeScript dan unit test lulus tanpa error.

---

### Phase 21: Resolusi Error Schema Cache koperasi_profile & Migrasi Tabel Profil Koperasi
**Status**: ✅ Complete
**Objective**: Mengatasi galat PostgREST "Could not find the table 'public.koperasi_profile' in the schema cache" dengan menyediakan skrip DDL SQL `017_create_koperasi_profile.sql`, serta mengimplementasikan graceful offline fallback (localStorage) pada service layer dan user feedback banner di admin panel.
**Depends on**: Phase 20

**Plans**:
- [x] Plan 21.1: Pembuatan DDL migrasi SQL, service layer resilient dengan offline fallback, dan visual notification banner

**Verification**:
- Berkas migrasi `supabase/migrations/017_create_koperasi_profile.sql` siap dijalankan di Supabase SQL Editor dengan constraint single row (`id = 1`) dan RLS policy lengkap.
- `settingsService.ts` memiliki fallback offline ganda (`localStorage` & default), mencegah uncaught error saat tabel Supabase belum termigrasi.
- Halaman admin `PengaturanKoperasi.tsx` menampilkan banner informatif mode lokal dan notifikasi toast yang jelas ketika tabel belum ada di database.
- 20 unit tests lulus dan build Vite sukses.

---

### Phase 22: Tahan Transaksi POS (F8), Auto-Expire Restock & Pengaturan Kasir
**Status**: ✅ Complete
**Objective**: Mengganti hotkey Tahan Transaksi dari F12 ke F8 (menghapus shortcut F8 Diskon yang tidak digunakan) guna menghindari konflik Developer Tools browser. Menyediakan modal daftar transaksi tertahan dengan aksi Reload dan Hapus, sistem auto-expire dengan pengembalian stok barang otomatis ke inventory (RPC cleanup), dan halaman Pengaturan Kasir untuk konfigurasi timeout tahan barang.
**Depends on**: Phase 21

**Plans**:
- [x] Plan 22.1: Migrasi skema database (pos_settings & RPC cleanup_expired_parked_sales) dan resilient service layer posSettingsService
- [x] Plan 22.2: Halaman admin Pengaturan Kasir dan integrasi navigasi Sidebar/App routing
- [x] Plan 22.3: Refaktor hotkey POS (F8), modal belanja ditahan (ParkedTransactionsModal), serta alur simpan/muat/hapus dengan restock inventori
- [x] Plan 22.4: Pengujian unit test posSettingsService dan verifikasi build integritas aplikasi

**Verification**:
- File migrasi `018_pos_settings_and_parked_auto_expire.sql` siap dijalankan dengan tabel `pos_settings`, kolom `expires_at`, dan RPC `cleanup_expired_parked_sales()`.
- Service layer `posSettingsService.ts` memiliki fallback offline ganda (`localStorage` & default), mencegah exception saat tabel Supabase belum termigrasi.
- Halaman admin `/admin/pengaturan-kasir` dapat mengubah konfigurasi timeout hold transaksi dan status persistensinya tersimpan rapi.
- Hotkey F8 di POS memicu penahanan transaksi tanpa membuka browser Developer Tools, tombol F8 Diskon dihapus dari header.
- Modal belanja ditahan menampilkan daftar transaksi, sisa waktu/status expired, tombol Muat Kembali (Reload) mengembalikan item ke kasir, dan tombol Hapus mengembalikan stok ke inventory.
- Auto-expire memulihkan stok inventori ketika waktu tahan transaksi melampaui batas waktu.
- Unit tests lulus 100% dan build Vite sukses.

---

---

### Phase 23: Relokasi Menu Laporan Retail & Stok ke Kelompok Toko Retail & Inventori
**Status**: ✅ Complete
**Objective**: Memindahkan item navigasi menu "Laporan Retail & Stok" (/admin/laporan-retail) dari seksi "LAPORAN & ANALITIK" ke seksi "TOKO RETAIL & INVENTORI" (tepat di bawah "Pengaturan Kasir") pada sidebar admin untuk alur kerja operasional retail yang lebih terintegrasi.
**Depends on**: Phase 22

**Plans**:
- [x] Plan 23.1: Relokasi item navigasi Laporan Retail & Stok di Sidebar.tsx
- [x] Plan 23.2: Validasi tipe TypeScript dan build integritas aplikasi

**Verification**:
- Menu "Laporan Retail & Stok" tampil di bawah "Pengaturan Kasir" pada seksi "TOKO RETAIL & INVENTORI".
- Menu tersebut tidak lagi muncul di bawah seksi "LAPORAN & ANALITIK".
- Kompilasi build npm run build sukses (exit code 0).

---

### Phase 24: Shift Buka & Tutup Kasir dengan Rekonsiliasi Kas Kecil POS
**Status**: ✅ Complete
**Objective**: Mengimplementasikan siklus shift operasional kasir (Buka Shift dengan modal kas kecil awal dan Tutup Shift dengan rekonsiliasi uang fisik aktual vs penjualan kas), penyekatan operasional kasir sebelum buka shift, pencatatan mutasi mutasi kas ke tabel `cash_flow`, dan integrasi laporan rekonsiliasi di Laporan Retail.
**Depends on**: Phase 22, Phase 23

**Plans**:
- [x] Plan 24.1: Skema Database cashier_shifts & Service Layer Mutasi Kasir
- [x] Plan 24.2: UI Modals Buka & Tutup Kasir serta Route Guard POS
- [x] Plan 24.3: Integrasi Laporan Retail & Rekonsiliasi, Unit Test & Build Verification

**Verification**:
- Tabel `cashier_shifts` dan relasi `sales.shift_id` terdefinisi di Supabase migration.
- `cashierShiftService.ts` mengelola pembukaan, rekonsiliasi, penutupan, dan mutasi `cash_flow` dengan dual-layer fallback.
- Modal Buka & Tutup Kasir berfungsi di POS, transaksi checkout diblokir sebelum buka shift.
- Tab 1 Laporan Retail memuat riwayat sesi shift kasir dan rekonsiliasi selisih kas.
- Seluruh unit tests vitest dan build produksi Vite (`npm run build`) sukses tanpa error.

---

### Phase 25: Batasi Metode Pembayaran Khusus Tunai untuk Non-Anggota di POS Kasir
**Status**: ✅ Complete
**Objective**: Membatasi metode pembayaran pada kasir POS agar pembeli Non-Anggota (pembeli umum) hanya diperbolehkan menggunakan metode Tunai.
**Depends on**: Phase 13, Phase 24

**Plans**:
- [x] Plan 25.1: Wave 1 - Quick Payment Buttons Guard & Non-Member Mode Sync
- [x] Plan 25.2: Wave 2 - Split Payment Modal Restriction for Non-Members
- [x] Plan 25.3: Wave 3 - Service Validation & Regression Tests

**Verification**:
- Pada tab Non-Anggota, tombol Potong Simpanan dan Bon Toko terkunci dan disabled.
- Modal Split Payment F9 mengunci input Simpanan & Bon Toko di angka 0 dan auto-focus pada Tunai.
- posCheckoutService menolak transaksi non-anggota jika terdapat komponen pembayaran non-tunai.
- Vitest tests lulus dan build Vite (npm run build) sukses tanpa error.

---

### Phase 26: Konfigurasi Dinamis Persentase Diskon Anggota di Pengaturan Kasir POS
**Status**: ✅ Complete
**Objective**: Menambahkan pengaturan persentase diskon anggota ke tabel `pos_settings`, menyediakan input persentase di menu admin `Pengaturan Kasir`, serta menghubungkannya secara reaktif ke modul POS kasir (keranjang, parked sales, modal struk kasir, cetak thermal, dan struk PDF).
**Depends on**: Phase 22, Phase 25

**Plans**:
- [x] Plan 26.1: Wave 1 - Database Migration & POS Settings Service Layer
- [x] Plan 26.2: Wave 2 - Admin POS Settings UI (Input Persentase Diskon Anggota)
- [x] Plan 26.3: Wave 3 - POS Dynamic Discount Integration (Cart, Parked Sales, Summary Panel & Receipts)
- [x] Plan 26.4: Wave 4 - Unit Tests & Build Verification
- [x] Plan 26.5: Wave 1 - Gap Closure (Hide Member Discount Row in POS SummaryPanel When Discount is Zero or Non-Member)

**Verification**:
- Kolom member_discount_percentage ada di pos_settings dengan default 5.0.
- Input persentase diskon anggota di halaman Pengaturan Kasir dapat diedit dan disimpan (ke DB & localStorage).
- POS kasir dan kalkulasi keranjang menggunakan persentase diskon dinamis dari pos_settings (bukan hardcoded 5%).
- Ringkasan POS, Struk Transaksi Selesai, dan Struk PDF mencetak persentase diskon sesuai nilai pengaturan (misal: "Diskon Anggota (10%):").
- Jika persentase 0% atau transaksi Non-Anggota, baris diskon anggota disembunyikan.
- Semua unit test Vitest lulus dan `npm run build` sukses 0 error.

---

### Phase 27: Perbaiki Fitur Cetak PDF Laporan Retail & Inventori Toko
**Status**: ✅ Complete
**Objective**: Mengganti implementasi cetak PDF berbasis window.print() di menu Laporan Retail (/admin/laporan-retail) dengan rendering tabel dokumen PDF mandiri menggunakan jspdf dan jspdf-autotable, merender header koperasi, kartu ringkasan omzet, dan tabel log transaksi lengkap beserta total agregasi footer.
**Depends on**: Phase 17, Phase 20

**Plans**:
- [x] Plan 27.1: Wave 1 - Implement Tabular Retail Report PDF Generator with jsPDF-AutoTable
- [x] Plan 27.2: Wave 2 - Connect Button Handler & Toast Feedback in Laporan Retail Page
- [x] Plan 27.3: Wave 3 - Build, Static Validation & Regression Tests

**Verification**:
- Tombol "Cetak PDF" pada /admin/laporan-retail mengunduh berkas PDF lanskap tanpa memicu dialog cetak browser (window.print()).
- Berkas PDF memuat nama koperasi, judul periode, ringkasan rekonsiliasi, serta tabel log transaksi penjualan.
- Kolom nominal terformat rapi dan baris footer memuat total agregasi rekonsiliasi.
- Notifikasi toast sukses muncul saat PDF berhasil digenerate.
- Unit test vitest lulus dan build produksi Vite (npm run build) exit code 0.

---

### Phase 28: Tampilkan Identitas & Nama Anggota Aktif pada Modal Pembayaran Kasir (F9)
**Status**: ✅ Complete
**Objective**: Menampilkan kartu banner identitas pembeli secara tegas di bagian atas modal penerimaan pembayaran kasir (Split Payment F9) di `SplitPaymentModal.tsx`, menampilkan nama lengkap anggota, nomor anggota / NRP, dan badge status keanggotaan (atau badge Non-Anggota jika pelanggan umum), serta meneruskan prop `selectedMember` dari halaman kasir utama di `src/pages/pos/index.tsx`.
**Depends on**: Phase 13, Phase 25

**Plans**:
- [x] Plan 28.1: Wave 1 - Pass Member Data & Render Header Info in Payment Modal
- [x] Plan 28.2: Wave 2 - Build, Unit Testing & Static Validation

**Verification**:
- Buka modal F9 saat anggota dipilih: modal menampilkan nama lengkap anggota, nomor NRP/ID, dan badge "Anggota Koperasi".
- Buka modal F9 saat non-anggota (pelanggan umum) dipilih: modal menampilkan keterangan "Transaksi Non-Anggota (Pelanggan Umum)" dan badge "Umum".
- State `selectedMember` diteruskan secara tepat dari `src/pages/pos/index.tsx`.
- Unit tests di `SplitPaymentModal.test.tsx` lulus dan Vite build `npm run build` sukses 0 error.

---

### Phase 29: Refactor Template & Parser Import Produk Tanpa Kolom Kategori
**Status**: ✅ Complete
**Objective**: Menghapus kolom 'kategori' dari template Excel produk (`template_katalog_produk.xlsx`), menyesuaikan template menjadi 7 kolom standar (`sku, nama_produk, satuan, harga_beli, harga_jual, stok_awal, min_stok_alert`), serta memperbarui service parser import agar memasukkan data produk dengan `category_id = null` tanpa memicu error validasi kategori.
**Depends on**: Phase 15

**Plans**:
- [x] Plan 29.1: Wave 1 - Remove Category Column from Download Template Generator
- [x] Plan 29.2: Wave 2 - Adapt Excel Import Parser, Summary Modal & Insertion Payload
- [x] Plan 29.3: Wave 3 - Build Verification, Unit Testing & Static Check

**Verification**:
- Klik tombol "Unduh Template": file Excel yang diunduh hanya memiliki 7 kolom tanpa kolom kategori.
- Unggah file template hasil pengisian tanpa kolom kategori: seluruh baris produk berhasil masuk ke tabel produk dengan `category_id = null` dan stok tercatat akurat.
- Toast notifikasi memberitahukan: "Berhasil mengimpor X produk baru. Kategori produk dapat diatur kemudian melalui menu edit produk."
- Seluruh unit tests Vitest dan build produksi Vite (`npm run build`) sukses tanpa error (exit code 0).

---

### Phase 30: Edit Faktur Pembelian dengan Audit Log & Rekonsiliasi Stok
**Status**: ✅ Complete
**Objective**: Mengimplementasikan fitur Edit Faktur Pembelian pada halaman `/admin/pembelian` untuk mengoreksi nomor faktur, tanggal, kuantitas, dan harga beli barang, dengan validasi wajib mengisi alasan perubahan (min. 10 karakter), pencatatan jejak audit (waktu, user, data sebelum & sesudah) ke `audit_logs`, serta rekonsiliasi delta stok master produk secara aman dan atomik.
**Depends on**: Phase 5, Phase 15

**Plans**:
- [x] Plan 30.1: Wave 1 - Database Migration & Atomic Stock Adjustment RPC
- [x] Plan 30.2: Wave 2 - Implement Purchase Service Layer & Audit Methods
- [x] Plan 30.3: Wave 3 - Build Edit Invoice Modal & Audit History Viewer in ManajemenPembelian.tsx
- [x] Plan 30.4: Wave 4 - Build Verification, Unit Testing & Static Check

**Verification**:
- Tombol Edit Faktur hanya muncul/aktif untuk pengguna ber-role admin di tabel riwayat faktur.
- Modal Edit memvalidasi alasan perubahan (wajib minimal 10 karakter) sebelum memperbolehkan simpan koreksi.
- Kuantitas dan harga beli item yang diubah berhasil memperbarui total nilai faktur dan menyesuaikan stok master produk secara atomik (dengan proteksi gagal simpan jika stok akhir menjadi minus).
- Modal Detail Faktur menampilkan riwayat catatan perubahan (waktu, nama pengubah, dan alasan koreksi).
- Seluruh unit tests Vitest dan build produksi Vite (`npm run build`) sukses tanpa error (exit code 0).

---

### Phase 31: Searchable Autocomplete Combobox Produk pada Modal Tambah Barang Masuk
**Status**: ✅ Complete
**Objective**: Mengganti elemen dropdown `<select>` produk statis pada modal "Tambah Barang Masuk" di alur Input Faktur Pembelian (`src/pages/admin/ManajemenPembelian.tsx`) dengan komponen reusable `ProductSearchAutocomplete.tsx`. Komponen ini mendukung pencarian instan berbasis nama dan SKU/Barcode, navigasi keyboard lengkap (ArrowUp, ArrowDown, Enter, Escape), floating dropdown, auto-fill harga beli master produk, serta auto-focus langsung ke field kuantitas/harga berikutnya.
**Depends on**: Phase 5, Phase 30

**Plans**:
- [x] Plan 31.1: Wave 1 - Build Keyboard-Accessible Product Autocomplete Component
- [x] Plan 31.2: Wave 2 - Integrate Autocomplete into Modal Tambah Barang Masuk in ManajemenPembelian.tsx
- [x] Plan 31.3: Wave 3 - Build Verification, Unit Testing & Static Check

**Verification**:
- Komponen `ProductSearchAutocomplete` merender input pencarian dengan icon Search, badge SKU, dan floating list responsif.
- Navigasi keyboard (ArrowDown, ArrowUp, Enter, Escape) bekerja mulus saat memilih item tanpa perlu mouse.
- Memilih produk otomatis mengisi `selectedProductId`, mengisi default `buy_price`, dan memfokuskan field Qty.
- Unit test dan production build Vite (`npm run build`) sukses tanpa error typechecking (exit code 0).

---

### Phase 32: Implementasi Modul Retur Pembelian ke Supplier dengan Otomatisasi Restock Klaim Selesai
**Status**: ✅ Complete
**Objective**: Membangun modul Manajemen Retur Pembelian ke Supplier di `/admin/retur-pembelian` (tabel riwayat faktur retur, detail faktur, modal edit, export Excel/PDF, dan formulir input dengan ProductSearchAutocomplete). Khusus untuk retur bertipe 'PIUTANG_PENGGANTIAN', menyediakan aksi atomik "Tandai Selesai / Terima Barang Pengganti" yang memperbarui status klaim menjadi 'SELESAI_DIGANTI' dan merestock kuantitas barang ke inventori tabel `products`.
**Depends on**: Phase 5, Phase 30, Phase 31

**Plans**:
- [x] Plan 32.1: Wave 1 - Skema Database Retur Pembelian & Atomic Restock Claim RPC
- [x] Plan 32.2: Wave 2 - Service Layer Retur Pembelian & Logika Mutasi Klaim
- [x] Plan 32.3: Wave 3 - UI Halaman Manajemen Retur & Formulir Input Retur Pembelian
- [x] Plan 32.4: Wave 4 - Static Verification, Unit Testing & Production Build

**Verification**:
- Tabel `purchase_returns`, `purchase_return_items`, dan RPC `complete_return_claim` terdefinisi di Supabase migration.
- `purchaseReturnService.ts` mengelola query daftar retur, pembuatan retur dengan validasi stok, update retur, penyelesaian klaim, dan fallback mock yang andal.
- Halaman `/admin/retur-pembelian` dan `/admin/retur-pembelian/input` terdaftar di router `App.tsx` dan link menu di `Sidebar.tsx`.
- Tombol "Terima Pengganti" hanya tampil untuk status 'MENUNGGU_PENGGANTIAN' dan tipe 'PIUTANG_PENGGANTIAN', serta saat diklik otomatis menambah stok kembali dan mencatat audit log.
- Seluruh unit tests Vitest dan build produksi Vite (`npm run build`) sukses tanpa error (exit code 0).

---

### Phase 33: Pindahkan Kelompok Menu Toko Retail & Inventori ke Atas Simpan Pinjam
**Status**: ✅ Complete
**Objective**: Memindahkan posisi seluruh grup navigasi "TOKO RETAIL & INVENTORI" beserta 7 submenunya (Kasir POS, Inventori Produk, Kategori Produk, Manajemen Pembelian, Retur Pembelian, Pengaturan Kasir, Laporan Retail & Stok) ke atas kelompok "SIMPAN PINJAM (KSP / USP)", tepat di bawah item/grup "Dashboard Operasional" pada sidebar navigasi admin (`src/components/layout/Sidebar.tsx` / `AdminSidebar.tsx`).
**Depends on**: Phase 32

**Plans**:
- [x] Plan 33.1: Wave 1 - Move TOKO RETAIL & INVENTORI Menu Group to Top Position in Sidebar
- [x] Plan 33.2: Wave 2 - Static Verification, Unit Testing & Vite Build

**Verification**:
- Array `navigationGroups` pada `src/components/layout/Sidebar.tsx` menempatkan "TOKO RETAIL & INVENTORI" tepat di bawah "OPERASIONAL" dan sebelum "SIMPAN PINJAM (KSP / USP)".
- Seluruh 7 submenu toko retail & inventori tetap utuh dengan rute, ikon Lucide, dan filter hak akses role yang sesuai.
- Re-export `AdminSidebar.tsx` dan `src/components/Sidebar.tsx` tetap valid.
- `npx vitest run` lulus 100% dan build produksi Vite (`npm run build`) exit code 0.

---

### Phase 34: Implementasi Laporan Mutasi Barang Gudang Sesuai Skema Database SIMKOP
**Status:** ✅ Complete
**Objective:** Membangun modul Laporan Mutasi Barang Gudang (Kartu Stok / Stock Ledger) di `/admin/laporan-mutasi` (di bawah kelompok TOKO RETAIL & INVENTORI) untuk melacak seluruh pergerakan barang keluar-masuk secara kronologis (Penjualan POS, Restock Pembelian, Pengeluaran Retur, dan Penerimaan Klaim Pengganti) menggunakan view database PostgreSQL terpadu, kalkulasi running balance, filter interaktif, serta ekspor Excel dan PDF Landscape.
**Depends on:** Phase 32, Phase 33

**Plans:**
- [x] Plan 34.1: Wave 1 - Skema Database PostgreSQL Unified Inventory Mutation View
- [x] Plan 34.2: Wave 2 - Service Layer & Perhitungan Saldo Berjalan (Running Balance)
- [x] Plan 34.3: Wave 3 - UI Laporan Mutasi Barang Gudang & Integrasi Navigasi Sidebar
- [x] Plan 34.4: Wave 4 - Utility Ekspor Excel & PDF Landscape Kartu Stok
- [x] Plan 34.5: Wave 5 - Verifikasi Tipe, Pengujian Otomatis & Vite Production Build

**Deliverables:**
- File migrasi `027_create_inventory_mutation_view.sql` dengan view `v_inventory_mutations`
- Service `inventoryMutationService.ts` dengan query mutasi dan kalkulasi saldo berjalan
- Halaman `LaporanMutasiBarang.tsx` dengan KPI cards, filter controls, dan tabel kartu stok
- Routing `/admin/laporan-mutasi` di `App.tsx` & menu navigasi di `Sidebar.tsx`
- Utility `mutationExporter.ts` untuk ekspor Excel (`exceljs`) dan PDF Landscape (`jspdf` + `jspdf-autotable`)
- Rangkaian unit test (`inventoryMutationService.test.ts`, `mutationExporter.test.ts`, `Sidebar.test.tsx`)

---

### Phase 35: Penyelarasan Tombol Export Excel & Cetak PDF Laporan Mutasi Barang
**Status:** ✅ Complete
**Objective:** Menyelaraskan seluruh tombol aksi header pada halaman Laporan Mutasi Barang Gudang (`src/pages/admin/LaporanMutasiBarang.tsx`) ke dalam satu baris horizontal (`flex-row`), dengan ukuran tinggi, padding, ikon, dan gap yang simetris dan konsisten sehingga tombol "Cetak PDF" tidak terlipat atau bertingkat ke baris bawah pada layar desktop/laptop.
**Depends on:** Phase 34

**Plans:**
- [x] Plan 35.1: Wave 1 - Refactor Header Action Buttons into Symmetric Flex Row
- [x] Plan 35.2: Wave 2 - Static Verification & Build Integrity

**Deliverables:**
- Tata letak tombol aksi header (Refresh, Export Excel, Cetak PDF) pada `LaporanMutasiBarang.tsx` tersusun horizontal, sejajar, dan simetris (`h-10`, `rounded-lg`).
- Verifikasi kompilasi TypeScript dan Vitest / Vite build lolos tanpa error (exit code 0).

---

### Phase 36: Searchable Autocomplete Produk Berbasis Keyboard pada Mode Kartu Stok Laporan Mutasi
**Status:** ✅ Complete
**Objective:** Mengganti `<select>` "Mode Kartu Stok (Produk)" pada `src/pages/admin/LaporanMutasiBarang.tsx` dengan `ProductSearchAutocomplete` yang mendukung pencarian real-time Nama/SKU/Barcode, navigasi keyboard (ArrowUp, ArrowDown, Enter, Escape), opsi "Semua Produk (Semua Mutasi Gudang)", dan tombol reset `X` satu klik.
**Depends on:** Phase 31, Phase 34

**Plans:**
- [x] Plan 36.1: Wave 1 - Extend ProductSearchAutocomplete (All-Option, onClear, Escape-Restore) & Integrasi di LaporanMutasiBarang
- [x] Plan 36.2: Wave 2 - Static Verification, Test Suite & Production Build

**Deliverables:**
- Prop opsional baru `allOptionLabel`, `onClear`, `inputClassName` + helper murni `buildAutocompleteOptions` (backward-compatible)
- Filter Mode Kartu Stok berbasis autocomplete dengan sentinel `'all'` tetap dipertahankan
- Tes unit komponen baru dan build Vite exit code 0

---

### Phase 37: Implementasi Kontrol Pagination pada Tabel Retur Pembelian
**Status:** ✅ Complete
**Objective:** Menambahkan kontrol pagination yang lengkap pada tabel riwayat retur di `src/pages/admin/ManajemenReturPembelian.tsx` dengan pilihan ukuran halaman (10, 25, 50, dan 100 baris), informasi rentang aktif ("Menampilkan X-Y dari Z faktur retur"), tombol navigasi halaman (Prev, Next, Current/Total Page), serta auto-reset ke halaman 1 saat query pencarian atau filter status/jenis berubah, selaras dengan antarmuka Manajemen Pembelian.
**Depends on:** Phase 32

**Plans:**
- [x] Plan 37.1: Wave 1 - Implement Pagination State, Slicing & Footer UI in ManajemenReturPembelian
- [x] Plan 37.2: Wave 2 - Static Verification, Test Suite & Production Build

**Deliverables:**
- State dinamis `pageSize` (10, 25, 50, 100) dan kalkulasi `paginatedReturns`
- Footer pagination responsif di bawah tabel retur pembelian
- Typecheck dan seluruh suite Vitest & Vite build 100% passing

---

### Phase 38: Konfigurasi Ukuran Kertas Printer Thermal Struk (58mm vs 80mm) di Pengaturan Kasir
**Status:** ✅ Complete
**Objective:** Menambahkan opsi konfigurasi ukuran kertas printer thermal kasir (58mm vs 80mm) di menu `/admin/pengaturan-kasir`, tersimpan di tabel `pos_settings` dan `localStorage`, serta menyesuaikan secara reaktif layout preview modal struk kasir (`ReceiptModal.tsx`), susunan baris barang, label tombol cetak thermal, dan aturan CSS `@media print`.
**Depends on:** Phase 20, Phase 26

**Plans:**
- [x] Plan 38.1: Wave 1 - Skema Database & Service Layer Ukuran Kertas Thermal (58mm vs 80mm)
- [x] Plan 38.2: Wave 2 - UI Switcher Ukuran Kertas di PengaturanKasir.tsx & Responsive Layout di ReceiptModal.tsx
- [x] Plan 38.3: Wave 3 - Static Verification, Full Test Suite & Production Build

**Deliverables:**
- File migrasi `028_add_receipt_paper_size_to_pos_settings.sql` dan update `posSettingsService.ts`
- Komponen radio card selector ukuran kertas 58mm vs 80mm di `PengaturanKasir.tsx`
- Layout preview struk dinamis dan styling print `@page` di `ReceiptModal.tsx`
- Pengujian unit otomatis dan build produksi Vite exit code 0

---

### Phase 39: Unggah Logo Koperasi ke Cloudinary & Render Dinamis di Login
**Status:** ✅ Complete
**Objective:** Mengintegrasikan modul unggah logo resmi koperasi ke Cloudinary REST API di halaman Pengaturan Koperasi (`/admin/pengaturan`), menyimpan URL publik (`logo_url`) ke database `koperasi_profile` & `localStorage`, serta me-render logo resmi tersebut secara dinamis pada portal login (`/login` / `LoginForm.tsx`).
**Depends on:** Phase 20, Phase 21

**Plans:**
- [x] Plan 39.1: Wave 1 - Skema Database & Cloudinary Upload Service Engine
- [x] Plan 39.2: Wave 2 - UI Upload Logo di Pengaturan Koperasi & Render Dinamis di Halaman Login
- [x] Plan 39.3: Wave 3 - Unit Testing, Static Typecheck & Build Verification

**Deliverables:**
- File migrasi `029_add_logo_url_to_koperasi_profile.sql` dan service `cloudinaryService.ts`
- Komponen uploader logo di `src/pages/admin/PengaturanKoperasi.tsx` lengkap dengan preview, upload progress, dan aksi hapus
- Rendering logo dinamis di `src/components/auth/LoginForm.tsx` dengan fallback aman
- Suite test unit Vitest dan build bundler Vite lulus 100%

---

### Phase 40: Tampilkan dan Simpan Data Migrasi Anggota Murni As-Is Sesuai File Excel Tanpa Rumus
**Status:** ✅ Complete
**Objective:** Menyesuaikan parsing dan pratinjau migrasi data anggota (14 kolom) agar menampilkan serta menyimpan data murni as-is dari file Excel: nilai simpanan wajib utuh tanpa komputasi pembagian per bulan, nilai tgl_awal_pinjaman murni teks/angka dari Excel, dan tampilan tabel modal pratinjau diperluas dengan scroll horizontal untuk memuat seluruh 12 kolom data.
**Depends on:** Phase 6, Phase 10

**Plans:**
- [x] Plan 40.1: Wave 1 - Pemetaan Data As-Is Murni Tanpa Rumus Komputasi di Parser Migrasi Anggota
- [x] Plan 40.2: Wave 2 - Tampilan Tabel Pratinjau Migrasi Multi-Kolom Lengkap & Scroll Horizontal
- [x] Plan 40.3: Wave 3 - Static Verification, Unit Testing & Production Build

**Deliverables:**
- Parsing data Excel murni as-is tanpa rumus di `memberExcelService.ts`
- Modal pratinjau migrasi multi-kolom horizontal scroll di `MemberMigrationModal.tsx`
- Suite test Vitest dan build produksi Vite exit code 0

---

### Phase 41: Refactor Aksi Manajemen Anggota: Hapus Tombol Delete & Tambahkan Modal Detail Migrasi Awal
**Status:** ✅ Complete
**Objective:** Menghapus tombol delete pada setiap baris anggota untuk melindungi integritas data relasional simpan pinjam, serta menambahkan tombol dan modal dialog "Detail Migrasi Awal" (14 kolom snapshot migrasi: pangkat, rekening, status, tanggal daftar, simpanan pokok/wajib/belanja/lebaran, dan data pinjaman bawaan).
**Depends on:** Phase 6, Phase 40

**Plans:**
- [x] Plan 41.1: Wave 1 - Refactor Kolom Aksi Tabel Anggota (Hapus Delete & Tambah Tombol Detail Migrasi)
- [x] Plan 41.2: Wave 2 - Modal Rincian Snapshot Migrasi Awal Anggota (14 Kolom)
- [x] Plan 41.3: Wave 3 - Static Verification, Unit Testing & Production Build

**Deliverables:**
- Kolom aksi yang aman dari risiko penghapusan anggota
- Komponen `MemberMigrationDetailModal.tsx` dan integrasi di `ManajemenAnggota.tsx`
- Suite test dan build bundler Vite lulus 100%

---

### Phase 42: Kebijakan Impor Anggota: Saldo As-Is & Timpa Mutlak (Exact Replacement Overwrite)
**Status:** ✅ Complete
**Objective:** Menerapkan kebijakan sanitasi angka murni as-is dari Excel (kebal titik/koma format Rupiah) dan mekanisme Idempotent Exact Replacement Overwrite saat sinkronisasi migrasi anggota dijalankan ulang, sehingga revisi file Excel menimpa mutasi migrasi lama alih-alih menjumlahkan/menggandakan saldo simpanan dan pinjaman.
**Depends on:** Phase 6, Phase 40, Phase 41

**Plans:**
- [x] Plan 42.1: Wave 1 - Robust As-Is Number Extraction & Sanitization in Excel Migration Parser
- [x] Plan 42.2: Wave 2 - Idempotent Exact Replacement (Timpa Penuh) pada Sinkronisasi Simpanan & Pinjaman
- [x] Plan 42.3: Wave 3 - Unit Testing Exact Replacement, Static Typecheck & Build Verification

**Deliverables:**
- Helper `parseAmount` yang kebal format titik ribuan di `memberExcelService.ts`
- Logika pembersihan mutasi migrasi lama sebelum insert transaksi baru pada `executeMigration`
- Suite pengujian unit Vitest dan build produksi Vite sukses exit code 0

---

### Phase 43: Pembetulan Logik Migrasi: Laksana Penggantian Baki Penuh (Exact Overwrite) Tanpa Akumulasi
**Status:** ✅ Complete
**Objective:** Memastikan pembersihan mutasi simpanan lama dijalankan secara komprehensif tanpa toleransi sisa (menggunakan filter multi-pattern pada deposit_transactions) dan memastikan modal rincian snapshot migrasi membaca nilai mutlak terkini dari transaksi tunggal, sehingga nilai simpanan pokok, wajib, belanja, dan lebaran tepat sama seperti revisi file Excel tanpa penambahan kumulatif.
**Depends on:** Phase 6, Phase 40, Phase 41, Phase 42

**Plans:**
- [x] Plan 43.1: Wave 1 - Pembersihan Mutasi Simpanan Lama Tanpa Syarat & Penimpaan Saldo Tunggal Mutlak
- [x] Plan 43.2: Wave 2 - Penyelarasan Pembacaan Snapshot Simpanan pada Modal Rincian Migrasi
- [x] Plan 43.3: Wave 3 - Unit Testing Exact Overwrite, Static Typecheck & Build Verification

**Deliverables:**
- Pembersihan mutasi deposit migrasi lama tanpa sisa di `executeMigration`
- Penyelarasan pembacaan transaksi tunggal di `MemberMigrationDetailModal.tsx`
- Suite unit test Vitest dan build produksi Vite sukses exit code 0

---

### Phase 44: Implementasi Impor Pinjaman Migrasi, Jadwal Angsuran & Rekonsiliasi Sisa Hutang
**Status:** ✅ Complete
**Objective:** Mengintegrasikan impor pinjaman historis anggota dari Excel ke dalam SIMKOP dengan mencatat rekening bank pada anggota, membuat pinjaman di loans, menyusun jadwal angsuran di loan_schedules sesuai tenor, menandai jadwal yang sudah terbayar (paid/partial) berdasarkan sisa hutang, serta menerapkan aturan exact overwrite idempoten untuk mencegah duplikasi baki hutang saat impor ulang.
**Depends on:** Phase 4, Phase 6, Phase 9, Phase 40, Phase 42, Phase 43

**Plans:**
- [x] Plan 44.1: Wave 1 - Data Parsing & Amortization Distribution Logic
- [x] Plan 44.2: Wave 2 - Atomic Loan Database Insertion with Idempotency
- [x] Plan 44.3: Wave 3 - Unit Testing, Static Verification & Build Check

**Deliverables:**
- Generator jadwal amortisasi migrasi `generateMigrationLoanSchedules` di `src/utils/memberMigrationParser.ts`
- Clean Overwrite & sinkronisasi data pinjaman di `src/services/memberExcelService.ts`
- Pratinjau data pinjaman & rekening di `src/components/members/MemberMigrationModal.tsx` & `ManajemenAnggota.tsx`
- Suite unit tests komprehensif dan build produksi Vite sukses exit code 0

---

### Phase 45: Implementasi Ekspor Excel & PDF 14 Kolom Komprehensif pada Manajemen Anggota
**Status:** ✅ Complete
**Objective:** Mengimplementasikan generator ekspor Excel dan PDF 14 kolom lengkap pada toolbar Manajemen Anggota yang mengekstraksi dan mengagregasi data identitas anggota, saldo riil 4 jenis simpanan (pokok, wajib, belanja, lebaran), serta pinjaman aktif dan sisa hutang, sehingga menghasilkan laporan lengkap yang identik dengan skema template migrasi.
**Depends on:** Phase 6, Phase 40, Phase 42, Phase 43, Phase 44

**Plans:**
- [x] Plan 45.1: Wave 1 - Comprehensive Member Report Data Fetcher
- [x] Plan 45.2: Wave 2 - Build Excel & PDF Exporters
- [x] Plan 45.3: Wave 3 - Connect Toolbar Buttons in ManajemenAnggota
- [x] Plan 45.4: Wave 4 - Comprehensive Testing, Static Verification & Build Check

**Deliverables:**
- Service penarikan data 14 kolom komprehensif `getMembersComprehensiveReport()` di `src/services/memberService.ts`
- Modul generator dokumen `exportMembersToExcel()` dan `exportMembersToPdf()` di `src/services/memberExporter.ts`
- Integrasi handler tombol ekspor dengan visual loading spinner dan toast feedback di `src/pages/admin/ManajemenAnggota.tsx`
- Suite unit testing komprehensif, validasi tipe statis (`tsc`), dan verifikasi build produksi (`vite build`) exit code 0

---

### Phase 46: Implementasi Opsi Tahun Dinamis Berdasarkan Tahun Pinjaman Belum Lunas Terlama pada Matriks Pinjaman
**Status:** ✅ Complete
**Objective:** Memperbarui dropdown filter tahun pada halaman Matriks Pinjaman (`src/pages/admin/LoanMatrix.tsx`) agar beradaptasi secara dinamis diawali dari tahun paling lama di mana terdapat pinjaman anggota yang belum lunas (status active/approved) hingga tahun saat ini dan proyeksi jatuh tempo, menggantikan rentang tahun statis.
**Depends on:** Phase 4, Phase 9, Phase 44

**Plans:**
- [x] Plan 46.1: Wave 1 - Dynamic Year Range Resolver Service & Unit Testing
- [x] Plan 46.2: Wave 2 - Bind Dynamic Year Selector in LoanMatrix.tsx
- [x] Plan 46.3: Wave 3 - End-to-End Component Testing, Static Verification & Build Check

**Deliverables:**
- Service helper `getLoanMatrixAvailableYears()` di `src/services/loanMatrixService.ts`
- State dan dropdown dinamis `availableYears` terikat di `src/pages/admin/LoanMatrix.tsx`
- Suite unit test `src/services/loanMatrixService.test.ts` dan pengujian komponen `src/pages/admin/LoanMatrix.test.tsx`
- Verifikasi build produksi Vite lolos exit code 0

---

### Phase 47: Implementasi Filter Tahun Dinamis Berdasarkan Tunggakan Simpanan & Saldo Simpanan Lebaran Menggantung
**Status:** ✅ Complete
**Objective:** Memperbarui dropdown pemilih tahun pada Matriks Tracking Pembayaran Simpanan Tahunan (`src/pages/admin/ComplianceMatrix.tsx`) agar diawali secara dinamis dari tahun paling lampau yang masih memiliki kewajiban simpanan menggantung (simpanan pokok belum lunas, simpanan lebaran belum dicairkan penuh, atau simpanan wajib menunggak oleh anggota aktif) hingga tahun berjalan, dan otomatis bergeser maju saat kewajiban telah terselesaikan.
**Depends on:** Phase 4, Phase 8, Phase 46

**Plans:**
- [x] Plan 47.1: Wave 1 - Dynamic Year Range Resolver Service & Unit Testing
- [x] Plan 47.2: Wave 2 - Bind Dynamic Year Selector in ComplianceMatrix.tsx
- [x] Plan 47.3: Wave 3 - End-to-End Component Testing, Full Test Suite, Static Verification & Build Check

**Deliverables:**
- Service query `getSavingsComplianceAvailableYears()` di `src/services/complianceService.ts`
- State dan dropdown dinamis `availableYears` terhubung di `src/pages/admin/ComplianceMatrix.tsx`
- Suite unit test `src/services/complianceService.test.ts` dan pengujian komponen `src/pages/admin/ComplianceMatrix.test.tsx`
- Verifikasi build produksi Vite dan suite pengujian Vitest lolos 100%

---

### Phase 48: Revisi Form Modal Tambah Anggota Baru pada Manajemen Anggota
**Status:** ✅ Complete
**Objective:** Memperkaya form modal "Tambah Anggota Baru" pada `src/pages/admin/ManajemenAnggota.tsx` dengan menambahkan field Nomor Rekening Bank (`bank_account_number`) dan Tanggal Bergabung (`tgl_awal_anggota`), serta mengimplementasikan fungsi service mutasi `createMember()` pada `src/services/memberService.ts` yang menyimpan data anggota baru ke tabel `anggota` dan menginisialisasi 4 akun simpanan dasar (Pokok, Wajib, Belanja, Lebaran) pada `member_deposits` dengan status aktif dan saldo Rp 0 tanpa mutasi dummy.
**Depends on:** Phase 6, Phase 40, Phase 45

**Plans:**
- [x] Plan 48.1: Wave 1 - Add Bank Account & Join Date Fields in Form Modal & createMember Service Integration
- [x] Plan 48.2: Wave 2 - Unit & Component Testing, Full Test Suite, Static Verification & Production Build Check

**Deliverables:**
- Fungsi mutasi `createMember` di `src/services/memberService.ts` dengan insert ke tabel `anggota` dan inisialisasi 4 akun simpanan dasar di `member_deposits`
- Form modal Tambah Anggota Baru di `src/pages/admin/ManajemenAnggota.tsx` diperkaya dengan input `bank_account_number` dan `tgl_awal_anggota`
- Suite pengujian unit dan komponen di `src/services/memberService.test.ts` dan `src/pages/admin/ManajemenAnggota.test.tsx`
- Verifikasi build produksi Vite (`npm run build`) dan TypeScript typecheck (`npm run typecheck`) lolos 100%

---

### Phase 49: Implementasi Tombol Reset Data Anggota, Riwayat Simpanan, dan Pinjaman (Clean Slate Verification)
**Status:** ✅ Complete
**Objective:** Mengimplementasikan fungsi PostgreSQL RPC atomik `reset_members_and_financial_records()` untuk membersihkan seluruh data anggota dan buku besar turunannya (simpanan, pinjaman, log audit rekening, dan clearance) sesuai urutan foreign keys, melepaskan relasi anggota pada transaksi kasir POS (`sales.member_id = NULL`) agar omzet toko tetap utuh, mengintegrasikan fungsi pemanggil RPC `resetAllMembersData()` pada `src/services/memberService.ts`, serta menambahkan tombol "Reset Data" dan dialog modal konfirmasi keamanan kata kunci (`DangerConfirmModal`) pada toolbar `src/pages/admin/ManajemenAnggota.tsx`.
**Depends on:** Phase 4, Phase 6, Phase 40, Phase 45

**Plans:**
- [x] Plan 49.1: Wave 1 - PostgreSQL RPC `reset_members_and_financial_records` & Member Service & UI Reset Integration
- [x] Plan 49.2: Wave 2 - Unit & Component Testing, Full Vitest Suite, Static Typecheck & Production Build Verification

**Deliverables:**
- Berkas migrasi database Supabase `supabase/migrations/030_create_reset_members_and_finances_rpc.sql`
- Method service `resetAllMembersData()` di `src/services/memberService.ts`
- Modal dialog bahaya (`DangerConfirmModal.tsx`) dan tombol "Reset Data" di `src/pages/admin/ManajemenAnggota.tsx`
- Unit tests dan component tests di `src/services/memberService.test.ts` dan `src/pages/admin/ManajemenAnggota.test.tsx`
- Verifikasi build produksi Vite dan validasi TypeScript lulus tanpa kesalahan

---

### Phase 50: Implementasi Lengkap Pengaturan Tarif Berjenjang & Buku Besar Matriks Simpanan (Checkbox Grid)
**Status:** ✅ Complete
**Objective:** Mengimplementasikan dua alur terpadu untuk pengelolaan Simpanan Wajib, Belanja, dan Lebaran: modul pengaturan tarif berjenjang mandiri di Pengaturan Koperasi (`/admin/pengaturan`) dengan proteksi anti-overlap otomatis, dan modal buku besar matriks interaktif per anggota (`SavingsLedgerMatrixModal.tsx`) di Matriks Pembayaran (`/admin/compliance-matrix`) berbasis grid bulan horizontal dengan checkbox interaktif yang dinamis mengikuti nominal tarif aktif periode tersebut serta tombol "Cocokkan Otomatis dengan Saldo Impor".
**Depends on:** Phase 8, Phase 47, Phase 49

**Plans:**
- [x] Plan 50.1: Wave 1 - Database Migration for Savings Rate Tiers & Service Layer with Anti-Overlap Resolver
- [x] Plan 50.2: Wave 2 - UI Form Pengaturan Tarif Simpanan Bertingkat di Pengaturan Koperasi
- [x] Plan 50.3: Wave 3 - Interactive Matrix Ledger Modal (Checkbox Grid) & Compliance Matrix Integration
- [x] Plan 50.4: Wave 4 - Static Verification, Full Vitest Suite & Production Build Check

**Deliverables:**
- Berkas migrasi `supabase/migrations/031_create_savings_rate_tiers.sql` dengan RLS dan initial seeds
- Modul `src/services/savingsRateService.ts` dengan CRUD, resolusi anti-overlap, dan resolver `getApplicableRate`
- Kartu form konfigurasi tarif dan modal tambah tarif di `src/pages/admin/PengaturanKoperasi.tsx`
- Komponen modal `src/components/compliance/SavingsLedgerMatrixModal.tsx` dengan checkbox grid per bulan dan aksi cocokkan saldo otomatis
- Integrasi klik anggota pada `src/pages/admin/ComplianceMatrix.tsx` untuk membuka modal buku besar
- Pengujian komprehensif Vitest dan verifikasi build produksi Vite

---

### Phase 51: Implementasi Fitur "Cocokkan Otomatis Semua Anggota" (Bulk Auto-Reconcile) pada Matriks Simpanan
**Status:** ✅ Complete
**Objective:** Menambahkan fitur rekonsiliasi massal otomatis untuk seluruh anggota aktif pada Matriks Tracking Pembayaran Simpanan (/admin/compliance-matrix) berbasis batch processing dan algoritma FIFO sesuai konfigurasi tarif bertingkat (savings_rate_tiers), dilengkapi modal konfirmasi pilihan jenis simpanan dan visualisasi progress bar interaktif.
**Depends on:** Phase 50

**Plans:**
- [x] Plan 51.1: Wave 1 - Bulk Auto-Reconcile Engine in savingsMatrixService.ts & Unit Tests
- [x] Plan 51.2: Wave 2 - Toolbar Action & Modal Progress Dialog in ComplianceMatrix.tsx
- [x] Plan 51.3: Wave 3 - Full Static Verification, Vitest Suite & Production Build

**Deliverables:**
- Modul src/services/savingsMatrixService.ts dengan engine batch rekonsiliasi multi-member dan pelaporan progres
- Unit tests komprehensif di src/services/savingsMatrixService.test.ts
- Tombol toolbar "Cocokkan Otomatis Semua Anggota" di src/pages/admin/ComplianceMatrix.tsx
- Modal dialog interaktif dengan konfirmasi, opsi jenis simpanan, active progress bar, dan pembaruan instan tabel matriks
- Pengujian komponen di src/pages/admin/ComplianceMatrix.test.tsx
- Verifikasi statis TypeScript dan production build Vite exit code 0

---

### Phase 52: Refactor Tampilan Sel Matriks Kepatuhan Simpanan Menjadi 3 Sub-Baris (Wajib, Belanja, Lebaran)
**Status:** ✅ Complete
**Objective:** Mengubah tampilan sel bulanan (Jan - Des) pada Matriks Tracking Pembayaran Simpanan Tahunan (/admin/compliance-matrix) dari indikator centang/badge tunggal menjadi tampilan matriks ringkas 3 sub-baris (Wajib, Belanja, Lebaran) dengan status dan nominal transparan, penyesuaian lebar kolom, dan interaksi klik buku besar.
**Depends on:** Phase 51

**Plans:**
- [x] Plan 52.1: Wave 1 - Data Contract Alignment in complianceService.ts & Unit Tests
- [x] Plan 52.2: Wave 2 - Multi-Row Cell UI in ComplianceMatrix.tsx & Component Tests
- [x] Plan 52.3: Wave 3 - Static Verification, Full Vitest Suite & Production Build

**Deliverables:**
- Interface `SavingsSubItem`, `MonthSavingsCell`, dan ekstensi `ComplianceMonthData` di `src/services/complianceService.ts`
- Unit tests untuk struktur granular per jenis simpanan di `src/services/complianceService.test.ts`
- Komponen sel 3 sub-baris vertikal dengan warna status (hijau/teal/merah/abu-abu) di `src/pages/admin/ComplianceMatrix.tsx`
- Kolom bulan responsive (~95px - 105px) dan interaksi klik sel pembuka `SavingsLedgerMatrixModal`
- Pengujian komponen sel di `src/pages/admin/ComplianceMatrix.test.tsx`
- Verifikasi statis TypeScript dan production build Vite exit code 0



---

### Phase 53: Ekspor & Impor Matriks Buku Besar Simpanan via Excel (.xlsx) dengan Formula Validasi Selisih
**Status:** Complete
**Objective:** Mengimplementasikan alur kerja audit simpanan berbasis Excel (.xlsx) horizontal per jenis simpanan (Wajib, Belanja, Lebaran) dengan formula Excel dinamis (=SUM(...), selisih saldo acuan, dan status validasi SEIMBANG/KURANG/LEBIH), conditional formatting, parser impor mutasi bulanan, pembersihan transaksi lama anti double-counting, dan batch insert ke buku besar deposit_transactions.
**Depends on:** Phase 52

**Plans:**
- [x] Plan 53.1: Wave 1 - Excel Exporter Engine with Difference Validation Formula & Unit Tests
- [x] Plan 53.2: Wave 2 - Excel Importer & Ledger Mutation Processor & Unit Tests
- [x] Plan 53.3: Wave 3 - Toolbar UI Integration in ComplianceMatrix.tsx, Modals & Component Tests
- [x] Plan 53.4: Wave 4 - Static Verification, Full Vitest Suite & Production Build

**Deliverables:**
- Modul generator src/utils/savingsMatrixExporter.ts dengan formula Excel dinamis dan styling validasi selisih
- Parser src/utils/savingsMatrixImporter.ts untuk ekstraksi mutasi bulanan dari lembar kerja Excel
- Fungsi importSavingsMatrixLedger di src/services/complianceService.ts untuk sinkronisasi batch buku besar
- Komponen src/components/compliance/SavingsMatrixImportModal.tsx dengan progress bar dan pratinjau parsing
- Toolbar tombol Ekspor & Impor di src/pages/admin/ComplianceMatrix.tsx
- Suite pengujian unit dan komponen lengkap di src/utils/*.test.ts, src/services/*.test.ts, dan src/pages/admin/*.test.tsx
- Verifikasi statis TypeScript dan production build Vite exit code 0

---

### Phase 54: Tampilkan Saldo Kas Riil Anggota (Net Bersih Setelah Belanja & Penarikan) pada Matriks Simpanan
**Status:** ✅ Complete
**Objective:** Menampilkan posisi keuangan kas riil anggota secara transparan dan akurat (memperhitungkan pengurangan akibat belanja potong simpanan di POS kasir dan penarikan tunai) langsung pada kolom Informasi Anggota di halaman Matriks Kepatuhan Simpanan melalui database view agregasi buku besar, pengayaan complianceService, dan kartu ringkasan kas riil.
**Depends on:** Phase 53

**Plans:**
- [x] Plan 54.1: Database View & Service Layer Net Savings Aggregation
- [x] Plan 54.2: Render Real Cash Balance in Member Information Column
- [x] Plan 54.3: Static Verification, Full Vitest Suite & Production Build

**Deliverables:**
- Skrip migrasi database `supabase/migrations/033_create_member_net_savings_view.sql` untuk view agregasi saldo kas riil
- Pengayaan `src/services/complianceService.ts` dengan properti `netSavings` (wajib, belanja, lebaran, total)
- Kartu visualisasi ringkas 'Kas Riil Anggota' di bawah nama anggota pada `src/pages/admin/ComplianceMatrix.tsx`
- Suite pengujian unit dan komponen di `src/services/complianceService.test.ts` dan `src/pages/admin/ComplianceMatrix.test.tsx`
- Verifikasi statis TypeScript dan production build Vite exit code 0

---

### Phase 55: Rapikan Layout Kas Riil Anggota pada Matriks Simpanan (No-Wrap & Tabular Nums)
**Status:** ✅ Complete
**Objective:** Merapikan tata letak kartu ringkasan Kas Riil Anggota pada kolom Informasi Anggota di halaman Matriks Tracking Pembayaran Simpanan Tahunan (`src/pages/admin/ComplianceMatrix.tsx`) agar tidak mengalami pemisahan atau line wrapping nominal mata uang, menetapkan lebar minimum kolom `min-w-[260px]`, dan menggunakan tipografi angka tabular (`tabular-nums`) yang rapi dan konsisten.
**Depends on:** Phase 54

**Plans:**
- [x] Plan 55.1: Enforce whitespace-nowrap and Expand Member Column Width
- [x] Plan 55.2: Static Verification, Full Vitest Suite & Production Build

**Deliverables:**
- Penerapan utilitas `whitespace-nowrap`, `tabular-nums`, dan lebar kolom `min-w-[260px] w-64 md:w-[280px] shrink-0` pada `src/pages/admin/ComplianceMatrix.tsx`
- Penataan visual kartu kas riil anggota dengan header badge emerald lembut dan rincian terstruktur
- Sinkronisasi assertion pengujian di `src/pages/admin/ComplianceMatrix.test.tsx`
- Verifikasi statis TypeScript (`tsc --noEmit`), Vitest suite 100%, dan build produksi Vite exit code 0

---

### Phase 56: Ubah Urutan Grid Matriks Buku Besar Simpanan Menjadi Bulan Terbaru (Descending)
**Status:** ✅ Complete
**Objective:** Mengubah penyusunan dan rendering kolom grid bulan pada modal "Buku Besar Matriks Simpanan (Checkbox Grid)" di halaman `/admin/compliance-matrix` (`src/components/compliance/SavingsLedgerMatrixModal.tsx`) menjadi urutan menurun (Descending / Reverse Timeline), sehingga kolom bulan saat ini/terbaru langsung berada di posisi paling kiri depan di seluruh tab (Simpanan Wajib, Simpanan Belanja, dan Simpanan Lebaran) tanpa menggeser integritas alokasi FIFO dan kalkulasi mutasi database.
**Depends on:** Phase 55

**Plans:**
- [x] Plan 56.1: Reverse Month Columns to Display Latest Month First
- [x] Plan 56.2: Build & Static Analysis Verification

**Deliverables:**
- Kolom tabel grid bulan pada modal buku besar tersusun secara menurun (periode terbaru di paling kiri)
- Penyelarasan header tabel (`<thead>`) dan baris checkbox `Setoran Rutin` (`<tbody>`)
- Integrasi parameter opsional `order` di `generateMonthGrid` pada `src/services/savingsMatrixService.ts`
- Unit test verifikasi urutan visual kolom di `src/components/compliance/SavingsLedgerMatrixModal.test.tsx`
- Verifikasi statis TypeScript (`tsc --noEmit`), Vitest suite 100%, dan Vite production build exit code 0

---

### Phase 57: Implementasi Auto-Scroll Horisontal ke Bulan Ini pada Modal Buku Besar Matriks Simpanan
**Status:** ✅ Complete
**Objective:** Mengembalikan urutan kronologis kolom matriks simpanan menjadi maju/Ascending (dari awal bergabung s/d terkini), dan menambahkan fungsi auto-scroll cerdas berbasis React useRef dan scrollIntoView / scrollLeft yang langsung mengarahkan tampilan layar ke kolom bulan berjalan saat modal dibuka atau saat tab berganti, disertai penanda visual ring highlight dan badge "Bulan Ini".
**Depends on:** Phase 56

**Plans:**
- [x] Plan 57.1: Restore Ascending Grid Order & Implement Auto-Scroll to Current Month Column
- [x] Plan 57.2: Static Analysis & Build Verification

**Deliverables:**
- Urutan kronologis kolom grid bulan pada modal buku besar kembali ke alur alami (Ascending: Jan awal s/d Des akhir)
- Penambahan ref scrollContainerRef dan currentMonthColRef pada kontainer overflow-x-auto dan th header bulan berjalan
- Efek auto-scroll horizontal cerdas (center view) saat modal selesai loading atau saat berganti tab
- Highlight visual ring emerald dan badge "Bulan Ini" pada kolom periode aktif
- Verifikasi TypeScript (tsc --noEmit), Vitest suite 100%, dan Vite production build exit code 0

---

### Phase 58: Implementasi Jejak Audit & Dokumentasi Bukti Pembayaran pada Matriks Simpanan
**Status:** ✅ Complete
**Objective:** Memperkuat Buku Besar Matriks Simpanan (`/admin/compliance-matrix` dan `SavingsLedgerMatrixModal.tsx`) menjadi sistem pencatatan yang akuntabel, transparan, dan dapat diaudit secara situasional. Setiap aksi penambahan, penyesuaian parsial, maupun penghapusan centang bulan mencatat metadata historis: nomor bukti/referensi (kwitansi), metode pembayaran, alasan/keterangan penyesuaian, tanggal eksekusi, serta identitas admin pelaksana (`created_by`), dilengkapi drawer/popover riwayat audit per sel dan tooltip nomor bukti pada matriks tahunan.
**Depends on:** Phase 57

**Plans:**
- [x] Plan 58.1: Database Schema Expansion & Service Layer Support for Evidence Documentation
- [x] Plan 58.2: Interactive Audit & Evidence Modal UI and Compliance Matrix Tooltip
- [x] Plan 58.3: Static Analysis, Full Test Suite & Production Build Verification

**Deliverables:**
- Migrasi database `034_add_audit_and_reference_to_deposit_transactions.sql` untuk kolom bukti referensi dan trigger audit log pembatalan
- Service layer `savingsMatrixService.ts` dengan interface `CheckMonthPayload` & fungsi `saveMonthDepositWithEvidence`, `cancelMonthDepositWithReason`, `getMonthAuditHistory`
- Modal dialog input bukti setoran (nominal, kwitansi, metode, catatan) dan modal konfirmasi uncheck dengan input wajib alasan pada `SavingsLedgerMatrixModal.tsx`
- Drawer / popover penampil kronologi riwayat audit per sel bulan
- Tooltip hover nomor kwitansi dan catatan bukti pembayaran pada sel matriks di `ComplianceMatrix.tsx`
- Verifikasi komprehensif: TypeScript typecheck, unit tests Vitest 100%, dan production build Vite exit code 0

---

### Phase 59: Integrasi Pembayaran Kasir POS Menggunakan Simpanan Belanja Anggota
**Status:** ✅ Complete
**Objective:** Mengintegrasikan saldo Simpanan Belanja anggota (deposit_types.code = 'BELANJA') sebagai metode pembayaran belanja di kasir POS (/admin/kasir). Pembayaran hanya diizinkan untuk anggota yang memiliki rekening simpanan belanja aktif dan saldo mencukupi. Setiap pembelanjaan menggunakan simpanan belanja akan langsung memotong saldo kas riil anggota secara atomik melalui RPC `process_pos_deposit_payment` dengan mencatatkan mutasi penarikan riil di `deposit_transactions` dan mengisi kolom `sales.paid_deposit`, tanpa mengacaukan perhitungan uang fisik laci kasir (Z-Report cash float).
**Depends on:** Phase 58

**Plans:**
- [x] Plan 59.1: Database RPC for Atomic Balance Deduction & Service Layer Integration
- [x] Plan 59.2: POS SplitPaymentModal Validation & Cashier Shift Reconciliation Guard
- [x] Plan 59.3: Static Verification, Comprehensive Test Suite & Production Build Verification

**Deliverables:**
- Berkas migrasi database `036_pos_spending_from_savings_function.sql` mendefinisikan RPC `process_pos_deposit_payment` dengan validasi anti-overdraft
- Integrasi pemanggilan RPC pada `posCheckoutService.ts` saat `paidDeposit > 0`
- Modal pembayaran `SplitPaymentModal.tsx` memvalidasi ketersediaan saldo, menampilkan badge saldo riil, mengunci input non-anggota/saldo nol, dan membatasi input ke nilai maksimum
- Verifikasi proteksi kas fisik laci kasir di `cashierShiftService.ts` memastikan `paid_deposit` tidak masuk ke `expected_cash`
- Pengujian unit tests Vitest 100% dan production build Vite exit code 0

---

### Phase 60: Tampilan Angka Nominal Angsuran Berwarna Dinamis di Matriks Pinjaman
**Status:** ✅ Complete
**Objective:** Merefaktor sel matriks bulanan pinjaman (/admin/loan-matrix) dari yang sebelumnya menampilkan ikon centang hijau menjadi tampilan angka nominal angsuran riil dengan format mata uang Indonesia dan penanda warna status dinamis (Hijau = Lunas, Kuning/Amber = Parsial, Merah = Menunggak, Abu-abu Putus-putus = Proyeksi, Strip = Di Luar Tenor), dilengkapi tooltip rincian angsuran serta legenda status visual pada halaman.
**Depends on:** Phase 59

**Plans:**
- [x] Plan 60.1: Align Monthly Cell Data Contract in loanMatrixService.ts
- [x] Plan 60.2: Render Colored Numeric Installments and Status Legend in LoanMatrix.tsx
- [x] Plan 60.3: Static Verification, Vitest Suite & Production Build Verification

**Deliverables:**
- Penambahan properti `year`, `dueDate`, dan type alias `MonthLoanCell` pada `src/services/loanMatrixService.ts`
- Komponen rendering sel pada `src/pages/admin/LoanMatrix.tsx` menampilkan angka nominal berformat mata uang ribuan dan warna status
- Legenda status visual (Lunas, Parsial, Menunggak, Proyeksi) pada halaman Matriks Pinjaman
- Pengujian unit Vitest 100% dan production build Vite exit code 0

---

### Phase 61: Transformasi Modal Buku Bantu Angsuran Pinjaman Menjadi Matriks Interaktif (UX Simpanan)
**Status:** ✅ Complete
**Objective:** Merombak total modal Buku Bantu Angsuran Pinjaman pada /admin/loan-matrix menjadi grid matriks interaktif yang identik dengan modal Buku Besar Matriks Simpanan (SavingsLedgerMatrixModal): kartu ringkasan real-time, bilah aksi cepat (centang s/d bulan ini, cocokkan otomatis saldo terangsur, batal centang), grid horizontal interaktif dengan auto-scroll ke bulan berjalan, pewarnaan status dinamis (Hijau, Kuning, Merah, Abu-abu), serta popover kwitansi & audit trail.
**Depends on:** Phase 60

**Plans:**
- [x] Plan 61.1: Data Engine for Loan Repayment Grid & Reconcile
- [x] Plan 61.2: Redesign LoanScheduleModal into Checkbox Matrix Grid
- [x] Plan 61.3: Static Verification, Vitest Suite & Production Build Verification

**Deliverables:**
- Service engine fungsi pelunasan massal, FIFO reconciliation, toggle repayment, dan data fetching pada `src/services/loanMatrixService.ts`
- Komponen `src/components/loans/LoanScheduleModal.tsx` dan integrasi kompatibilitas `LoanLedgerModal.tsx`
- Integrasi ke halaman `src/pages/admin/LoanMatrix.tsx`
- Unit testing komprehensif dan verifikasi build

---

### Phase 62: Tampilkan Total Kumulatif Terbayar s/d Bulan Tertentu pada Hover Tooltip Matriks Pinjaman
**Status:** ✅ Complete
**Objective:** Memperbarui kartu popover/tooltip yang muncul saat mengarahkan mouse (hover) ke sel bulan pinjaman pada /admin/loan-matrix (LoanMatrix.tsx) agar menghitung dan menampilkan total akumulasi angsuran yang telah terbayar (cumulative paid) sejak awal pinjaman hingga periode/bulan yang sedang di-hover (misal: "Rp 9.761.905"), menggantikan tampilan nominal terbayar satu bulan saja.
**Depends on:** Phase 61

**Plans:**
- [x] Plan 62.1: Data Contract & Cumulative Paid Calculation Engine
- [x] Plan 62.2: Bind Cumulative Paid Amount to Popover Component & Component Tests
- [x] Plan 62.3: Static Analysis, Vitest Suite & Production Build Verification

**Deliverables:**
- Penambahan properti `cumulativePaidAmount` dan engine akumulasi kronologis di `src/services/loanMatrixService.ts`
- Helper `getCumulativePaidUpToMonth` untuk kalkulasi kumulatif
- Binding akumulasi terbayar pada popover hover tooltip di `src/pages/admin/LoanMatrix.tsx`
- Pengujian unit dan komponen komprehensif di `src/services/loanMatrixService.test.ts` dan `src/pages/admin/LoanMatrix.test.tsx`
- Verifikasi static check dan production build

---

### Phase 63: Otomatisasi Input Nominal Pelunasan Kekurangan Angsuran pada Modal Dokumentasi Bukti Pelunasan
**Status:** ✅ Complete
**Objective:** Mengotomatisasi pengisian nominal kekurangan angsuran (auto-populate deficit amount) pada modal "Dokumentasi Bukti Pelunasan Angsuran" di Buku Bantu Angsuran Pinjaman (LoanScheduleModal / LoanLedgerModal) ketika status angsuran parsial, melengkapi nomor kwitansi, catatan keterangan default ("Pelunasan selisih/kekurangan pembulatan angsuran bulan ke-[bulan]"), serta memperbarui engine akumulasi pembayaran di loanMatrixService agar melunasi sisa kekurangan secara tepat menjadi status lunas (PAID).
**Depends on:** Phase 62

**Plans:**
- [x] Plan 63.1: Auto-Populate Remaining Balance & Service Payment Accumulation Engine
- [x] Plan 63.2: Static Verification, Vitest Suite & Production Build Verification

**Deliverables:**
- Helper kalkulasi sisa angsuran `calculateRemainingInstallmentDeficit` di service pinjaman
- Auto-populate nominal sisa kekurangan pada form input "Nominal Pembayaran (Rp)" di `LoanScheduleModal.tsx`
- Auto-generate catatan keterangan default untuk pelunasan selisih pembulatan
- Default metode pembayaran terpilih `'potong_gaji'` dan nomor kwitansi rapi
- Engine akumulasi `toggleLoanSchedulePaid` pada `src/services/loanMatrixService.ts` yang mengakumulasikan pembayaran sebelumnya sehingga sisa pelunasan mengubah status jadwal menjadi lunas (`paid`)
- Unit testing di `LoanScheduleModal.test.tsx` dan `loanMatrixService.test.ts`
- Static verification dan production build

---

### Phase 64: Relokasi Toolbar Tombol Aksi Matriks Pinjaman ke Baris Filter dan Pencarian
**Status:** ✅ Complete
**Objective:** Memindahkan kelompok tombol aksi utama Matriks Pinjaman (`[☑ Centang Semua s/d Bulan Ini]`, `[🔄 Cocokkan Otomatis dengan Saldo Terangsur]`, dan `[📥 Export Excel]`) dari header atas halaman ke dalam bilah toolbar kontrol filter dan pencarian di `src/pages/admin/LoanMatrix.tsx`, bersanding sejajar di antara filter dropdown dan pemilih tahun.
**Depends on:** Phase 63

**Plans:**
- [x] Plan 64.1: Relocate Action Buttons to Filter Toolbar Row
- [x] Plan 64.2: Static Verification, Full Vitest Suite & Production Build Verification

**Deliverables:**
- Header atas yang bersih dan rapi hanya berisi judul dan breadcrumb
- Toolbar filter tabel terintegrasi dengan pencarian, status filter, 3 tombol aksi, dan pemilih tahun
- Unit & component tests di `LoanMatrix.test.tsx`
- Static verification dan production build pass

---

### Phase 65: Tabel Data Gaji & Rekening dengan Autocompletion & Pagination di /admin/import-gaji
**Status:** ✅ Complete
**Objective:** Menambahkan visibilitas master data gaji (Take Home Pay) dan nomor rekening bank anggota yang tersimpan di database pada halaman Import Gaji & Rekening (`/admin/import-gaji`), dilengkapi dengan Search Box berkemampuan Autocompletion (pencarian NRP & Nama, dukungan navigasi keyboard), kontrol pagination fleksibel (10/25/50/100 baris per halaman), serta auto-refetch setelah proses impor berkas rekonsiliasi.
**Depends on:** Phase 64, Phase 10

**Plans:**
- [x] Plan 65.1: Reusable MemberSearchAutocomplete Component & Member Salary Fetch Service
- [x] Plan 65.2: Salary & Account Data Table, Autocomplete Search Toolbar, and Pagination Controls on /admin/import-gaji

**Deliverables:**
- Komponen `src/components/common/MemberSearchAutocomplete.tsx` dengan dukungan keyboard navigation (`ArrowDown`, `ArrowUp`, `Enter`, `Escape`) dan filter pencarian instan
- Unit test komprehensif `src/components/common/MemberSearchAutocomplete.test.tsx`
- Service query paged data gaji & rekening `fetchMembersSalaryAndAccounts` di `src/services/salaryImportService.ts` beserta unit test `src/services/salaryImportService.test.ts`
- Tampilan tabel responsif di bawah formulir upload pada `src/pages/admin/SalaryImport.tsx` lengkap dengan badge status rekening, pagination switcher, dan auto-refetch
- Verifikasi static typecheck `tsc --noEmit` dan production build pass

---

### Phase 66: Tampilkan Nilai Perkiraan Sisa THP dan Defisit Ambang Batas pada Validasi Pengajuan Pinjaman
**Status:** ✅ Complete
**Objective:** Menampilkan nilai perkiraan sisa THP saat ini (`Sisa THP Akhir`) beserta nilai defisit/kekurangannya terhadap ambang batas Rp 1.500.000 pada kotak validasi kelayakan pengajuan pinjaman (`/admin/pengajuan-pinjaman`), serta menjamin ketahanan pemanggilan data `master_thp` / `take_home_pay` / `salary` anggota pemohon.
**Depends on:** Phase 65, Phase 9

**Plans:**
- [x] Plan 66.1: Dynamic THP Deficit Validation & Resilient Member THP Data Binding

**Deliverables:**
- Penyelarasan kueri `getMemberTHP` di `src/services/loanService.ts` dengan fallback multi-kolom (`master_thp ?? take_home_pay ?? salary ?? 0`)
- Rincian dinamis perkiraan nominal sisa THP dan defisit/kekurangan terhadap batas minimum Rp 1.500.000 di `src/pages/admin/PengajuanPinjaman.tsx`
- Catatan kontekstual edukatif jika master THP anggota bernilai Rp 0
- Unit tests di `src/services/loanService.test.ts` dan `src/pages/admin/PengajuanPinjaman.test.tsx`
- Verifikasi build produksi `npm run build` dan typecheck lulus tanpa error

---

### Phase 67: Tampilkan Riwayat Permohonan Pinjaman yang Sudah Diapprove di /admin/approval
**Status:** ✅ Complete
**Objective:** Menampilkan riwayat permohonan pinjaman yang telah disetujui (`approved`, `active`, `completed`/`paid_off`) pada antarmuka Persetujuan Pinjaman (`/admin/approval` di `src/pages/admin/ApprovalPinjaman.tsx`) dengan menambahkan tab navigasi status ("Menunggu Persetujuan", "Sudah Disetujui", "Semua Permohonan"), counter badge dinamis, perluasan kueri data pada `loanService.getLoanApplications`, aksi kontekstual pada tabel, ekspor Excel/PDF adaptif, dan pengujian unit komprehensif.
**Depends on:** Phase 66, Phase 4

**Plans:**
- [x] Plan 67.1: Approved Loan Applications History & Status Tab Navigation

**Deliverables:**
- Fleksibilitas kueri status `getLoanApplications` pada `src/services/loanService.ts`
- Navigasi tab status ("Menunggu Persetujuan", "Sudah Disetujui", "Semua Permohonan") dengan badge count di `src/pages/admin/ApprovalPinjaman.tsx`
- Kolom aksi kontekstual (hanya tampilkan Setujui/Tolak untuk status draft/pending, tampilkan Detail untuk status disetujui)
- Unit test komprehensif di `src/services/loanService.test.ts` dan `src/pages/admin/ApprovalPinjaman.test.tsx`
- Verifikasi typecheck dan build produksi tanpa regresi

---

### Phase 68: Implementasi Menu Laporan Terintegrasi Pengawasan & Pencairan Simpanan
**Status:** ✅ Complete
**Objective:** Mengimplementasikan menu khusus "Laporan Pengawasan & Pencairan Simpanan" (`/admin/laporan-penarikan`) di kelompok SIMPAN PINJAM (KSP / USP) yang menyajikan visibilitas menyeluruh atas arus kas keluar penarikan simpanan, audit bukti pencairan, deteksi kewajiban anggota (sisa pinjaman aktif / cross-obligation alert), indikator rasio likuiditas simpanan sukarela/lebaran, rekapitulasi metode pencairan (Tunai Kas vs Transfer Bank), cetak ulang bukti kwitansi, dan ekspor Excel & PDF.
**Depends on:** Phase 67, Phase 54

**Plans:**
- [x] Plan 68.1: Service Layer & Data Engine for Withdrawal Surveillance & Aggregation
- [x] Plan 68.2: UI Dashboard, Receipt Modal, Routing & Navigation Integration

**Deliverables:**
- Layanan data `src/services/withdrawalReportService.ts` (kueri agregasi, audit bukti pencairan, deteksi kewajiban pinjaman aktif anggota, dan ekspor Excel)
- Antarmuka dashboard `src/pages/admin/LaporanPenarikanSimpanan.tsx` (KPI cards, filter tanggal/simpanan/metode/kewajiban, tabel mutasi, modal kwitansi cetak)
- Pendaftaran navigasi menu di `src/components/layout/Sidebar.tsx` dan route di `src/App.tsx`
- Pengujian unit komprehensif pada service layer dan komponen UI
- Build produksi Vite dan typecheck bersih tanpa error

---

### Phase 69: Pertahankan Posisi Scroll Sidebar Navigasi saat Berpindah Menu Halaman
**Status:** ✅ Complete
**Objective:** Mencegah kontainer scroll menu navigasi kiri (`Sidebar.tsx` / `AdminLayout.tsx`) melompat kembali ke posisi paling atas saat pengguna mengklik menu di kelompok navigasi bawah (seperti Manajemen Anggota, Buku Besar Belanja, atau Laporan Keuangan), dengan menerapkan retensi posisi scroll berbasis `sessionStorage` (`simkop_sidebar_scroll_top`) dan auto-scroll kontekstual (`scrollIntoView`) pada menu aktif saat terjadi pergantian rute.
**Depends on:** Phase 68, Phase 2

**Plans:**
- [x] Plan 69.1: Sidebar Scroll Position Persistence & Contextual Auto-Focus

**Deliverables:**
- Retensi posisi scroll otomatis via `sessionStorage` pada kontainer scrollable di `src/components/layout/AdminLayout.tsx`
- Pemulihan posisi scroll dan auto-scroll kontekstual `scrollIntoView` ke elemen menu aktif di `src/components/layout/Sidebar.tsx`
- Pengujian unit di `src/components/layout/Sidebar.test.tsx`
- Verifikasi build produksi Vite bebas error

---

### Phase 70: Sinkronisasi Default Jumlah Master Simpan Pinjam dengan Tarif Iuran Bertingkat dan Integrasi Validasi Pengajuan Pinjaman
**Status:** ✅ Complete
**Objective:** Menyelaraskan nilai "Default Jumlah" pada halaman Master Produk Simpan Pinjam (`/admin/master-simpan-pinjam` di `src/pages/admin/ManajemenProdukSimpanPinjam.tsx`) agar secara dinamis mengambil tarif aktif dari "Konfigurasi Tarif Iuran Simpanan Bertingkat" (`savings_rate_tiers` / `savingsRateService`), tetap mempertahankan atribut master produk (`Kode`, `Nama`, `Frekuensi`, `Bisa Ditarik?`), serta mengintegrasikan nilai kewajiban simpanan rutin aktif tersebut sebagai komponen pengurang THP dalam validasi kelayakan plafon dan tenor pinjaman pada `/admin/pengajuan-pinjaman`.
**Depends on:** Phase 69, Phase 4, Phase 67

**Plans:**
- [x] Plan 70.1: Dynamic Rate Resolver for Master Deposit Types & Display Effective Tier Amount
- [x] Plan 70.2: Integrate Active Savings Deductions & Tenor Constraints into Loan Application Validation

**Deliverables:**
- Resolver tarif simpanan aktif (`getActiveSavingsRateTiers` / `getDepositTypes` diperluas dengan `effective_amount`) di `src/services/koperasiService.ts` dan `src/services/savingsRateService.ts`
- Tampilan kolom Default Jumlah yang tersinkronisasi dinamis dengan badge "* Sinkron Tarif Bertingkat" di `src/pages/admin/ManajemenProdukSimpanPinjam.tsx`
- Pengurangan kewajiban iuran simpanan rutin aktif terhadap Master THP dalam `loanService.getMemberTHP` dan validasi `loanService.applyLoan` di `src/services/loanService.ts`
- Panel simulasi THP dan validasi batas minimal Rp 1.500.000 dengan kalkulasi komprehensif serta rekomendasi tenor di `src/pages/admin/PengajuanPinjaman.tsx`
- Pengujian unit komprehensif dan verifikasi build produksi Vite bebas error

---

### Phase 71: Tambahkan Simpanan Pokok ke Konfigurasi Tarif Simpanan Bertingkat di /admin/pengaturan
**Status:** ✅ Complete
**Objective:** Menambahkan opsi Simpanan Pokok (`POKOK`) ke modal konfigurasi tarif bertingkat di `/admin/pengaturan`, memetakan dan mengelola tarif bertingkat untuk Simpanan Pokok di `savingsRateService.ts`, serta menghubungkan tarif aktif Simpanan Pokok ke Master Produk Simpan Pinjam (`/admin/master-simpan-pinjam`) dan pendaftaran anggota baru.
**Depends on:** Phase 70, Phase 50

**Plans:**
- [x] Plan 71.1: Support 'POKOK' in savingsRateService.ts & PengaturanKoperasi.tsx
- [x] Plan 71.2: Bind Active Pokok Rate to Master Products, Member Registration & Full Verification

**Deliverables:**
- Penambahan tipe, label, default seed, dan helper resolusi tarif aktif untuk kode `POKOK` di `src/services/savingsRateService.ts`
- Opsi Simpanan Pokok di modal "+ Tambah Kenaikan Tarif", label/placeholder nominal dinamis, badge visual 'Simpanan Pokok', dan keterangan "(Sekali Bayar / Awal)" di `src/pages/admin/PengaturanKoperasi.tsx`
- Sinkronisasi dinamis tarif Simpanan Pokok ke `getDepositTypes()` dan tampilan tabel master di `src/pages/admin/ManajemenProdukSimpanPinjam.tsx` serta registrasi anggota di `src/services/memberService.ts` / `src/pages/admin/ManajemenAnggota.tsx`
- Pengujian unit komprehensif dan verifikasi build produksi Vite bebas error

---

### Phase 72: Penguraian Mundur Simpanan Wajib Bertingkat dan Validasi Selisih Impor Excel
**Status:** ✅ Complete
**Objective:** Mengimplementasikan mesin penguraian mundur (reverse chronological breakdown) dari bulan berjalan hingga tanggal awal anggota berdasarkan konfigurasi tarif bertingkat (`savings_rate_tiers`), pengabaian penguraian periode historis pra-2020 sebagai saldo utuh lump-sum, serta penyajian badge peringatan audit selisih transparan dan modal inspeksi rincian uraian bulanan pada Pratinjau Migrasi Anggota di `/admin/anggota`.
**Depends on:** Phase 71, Phase 50, Phase 44

**Plans:**
- [x] Plan 72.1: Reverse Chronological Breakdown & Difference Validator in Migration Parser
- [x] Plan 72.2: Warning Badges & Breakdown Inspection in Preview Modal
- [x] Plan 72.3: Verification, Full Test Suite, and Production Build Check

**Deliverables:**
- Fungsi mesin `computeReverseWajibBreakdown` dan pengujian unit komprehensif di `src/utils/memberMigrationParser.ts`
- Props dan integrasi tarif berjenjang simpanan wajib aktif di `src/pages/admin/ManajemenAnggota.tsx`
- Tampilan badge selisih (merah/oranye), seimbang (hijau), dan saldo utuh pra-2020 (biru) beserta modal detail uraian di `src/components/members/MemberMigrationModal.tsx`
- Verifikasi otomatis via vitest dan build produksi Vite bebas error

---

### Phase 73: Implementasi Windowing 12 Bulan Bergulir dengan Saldo Bawaan Akumulatif pada Matriks Tracking Simpanan
**Status:** ✅ Complete
**Objective:** Mengimplementasikan jendela bergulir (rolling window) 12 bulan terakhir pada Matriks Kepatuhan Simpanan (`/admin/compliance-matrix`), merangkum transaksi masa lampau pra-12 bulan sebagai Saldo Bawaan (Opening Balance) yang digulung ke kolom bulan pertama yang tampil, dan mengakumulasikan saldo secara berantai bulan demi bulan hingga bulan berjalan sehingga saldo akhir tepat seimbang dengan total impor Excel per anggota.
**Depends on:** Phase 72, Phase 54, Phase 52, Phase 50

**Plans:**
- [x] Plan 73.1: Rolling 12-Month Window & Carry-Forward Ledger Engine
- [x] Plan 73.2: Dynamic Rolling Headers & Cumulative Tooltips in ComplianceMatrix
- [x] Plan 73.3: Static Verification, Full Test Suite, and Production Build Check

**Deliverables:**
- Generator `getRolling12Months` dan tipe data `MonthPeriod` di `src/services/complianceService.ts`
- Perhitungan Saldo Bawaan pra-12 bulan dan running balance berantai pada `getComplianceMatrixData`
- Header dinamis 12 bulan bergulir dan sel dengan penanda Saldo Bawaan serta tooltip akumulatif di `src/pages/admin/ComplianceMatrix.tsx`
- Pengujian unit otomatis di `src/services/complianceService.test.ts` dan `src/pages/admin/ComplianceMatrix.test.tsx`
- Verifikasi linting dan build produksi Vite

---

### Phase 74: Terapkan Jendela 12 Bulan Bergulir Lintas Tahun Berdasarkan Bulan Pembayaran Terakhir Anggota di Matriks Simpanan
**Status:** ✅ Complete
**Objective:** Mengimplementasikan jendela 12 bulan bergulir lintas tahun berdasarkan bulan pembayaran terakhir anggota (misal Nov-25 s/d Okt-26) pada Matriks Tracking Simpanan (`/admin/compliance-matrix`), menambahkan kolom khusus Saldo Awal Pra-Jendela sebelum kolom bulan pertama, dan menjaga running cumulative balance tetap seimbang sempurna dengan saldo kas riil anggota.
**Depends on:** Phase 73

**Plans:**
- [x] Plan 74.1: Cross-Year Rolling Window & Prior Balance Summary Engine
- [x] Plan 74.2: Dynamic Table Headers & Prior Balance Summary Column in ComplianceMatrix
- [x] Plan 74.3: Static Verification, Full Test Suite, and Production Build Check

**Deliverables:**
- Generator `getRolling12MonthRange` dan kalkulasi `priorSummary` di `src/services/complianceService.ts`
- Kolom Saldo Awal dan 12 kolom bulan bergulir lintas tahun di `src/pages/admin/ComplianceMatrix.tsx`
- Pengujian unit otomatis di `src/services/complianceService.test.ts` dan `src/pages/admin/ComplianceMatrix.test.tsx`
- Verifikasi komprehensif type check dan build produksi Vite

---

### Phase 75: Standarisasi Penomoran Otomatis Kwitansi Pelunasan Angsuran (KW-PINJ) Anti-Bentrok
**Status:** ✅ Complete
**Objective:** Menerapkan standarisasi format deterministik dan dinamis penomoran kwitansi cicilan pinjaman (`KW-PINJ/{loan_number}/B{period}/{YYYYMMDD}-{RAND3}`) di frontend modal pelunasan (`LoanScheduleModal`), serta mengamankan integritas transaksi database PostgreSQL Supabase dengan trigger fallback otomatis anti-bentrok pada tabel `loan_repayments`.
**Depends on:** Phase 74

**Plans:**
- [x] Plan 75.1: Database Integrity & Auto-Fallback Trigger (PostgreSQL)
- [x] Plan 75.2: Standardize Frontend Receipt Generator Utility
- [x] Plan 75.3: Connect Generator to Repayment Modal & Service Layer
- [x] Plan 75.4: Static Verification, Full Test Suite, and Production Build Check

**Deliverables:**
- Skrip migrasi Supabase `supabase/migrations/041_add_loan_repayments_receipt_trigger.sql` dengan trigger function `fn_ensure_loan_receipt_number`
- Generator utilitas kwitansi terpusat `src/utils/receiptGenerator.ts` beserta unit test `src/utils/receiptGenerator.test.ts`
- Integrasi generator pada modal bukti pelunasan `src/components/loans/LoanScheduleModal.tsx` dan service layer `loanMatrixService.ts` / `loanScheduleService.ts`
- Verifikasi komprehensif seluruh test suite dan build produksi Vite

---

### Phase 76: Integrasi Pilihan Jenis Pinjaman dan Pembatasan Tenor Dinamis pada Pengajuan Pinjaman Baru
**Status:** ✅ Complete
**Objective:** Menambahkan pemilih "Jenis Pinjaman" dinamis dari `public.loan_types` pada form pengajuan pinjaman baru (`/admin/pengajuan-pinjaman`), membatasi dropdown tenor secara dinamis mengikuti `max_duration_months` produk (misal: maks 6 bulan untuk DARURAT, 12 bulan untuk REGULER), dan mengikat `loan_type_id` pada payload simpan pinjaman tanpa memengaruhi tenor pinjaman lama yang sudah berjalan.
**Depends on:** Phase 75

**Plans:**
- [x] Plan 76.1: Active Loan Types Service & Dynamic Tenor State Generation
- [x] Plan 76.2: UI Form Field Integration & Submission Payload Binding
- [x] Plan 76.3: Comprehensive Unit Testing, Static Verification & Production Build

**Deliverables:**
- Penambahan fungsi `getActiveLoanTypes` dan dukungan `loanTypeId` pada `loanService.ts`
- Form kontrol Jenis Pinjaman dan kalkulasi dinamis batas tenor di `PengajuanPinjaman.tsx`
- Validasi submit dan binding `loan_type_id` pada payload pembuatan pinjaman baru
- Unit test terverifikasi di `PengajuanPinjaman.test.tsx` & `loanService.test.ts`, lolos `tsc --noEmit` dan `npm run build`

---

### Phase 77: Dukung Multi-Pinjaman Berjalan per Anggota pada Matriks Pinjaman (/admin/loan-matrix)
**Status:** ✅ Complete
**Objective:** Mendukung anggota yang memiliki lebih dari satu pinjaman aktif yang berjalan bersamaan pada Matriks Pinjaman (`/admin/loan-matrix`). Mengubah model data dari deduplikasi berbasis `member_id` menjadi berbasis pinjaman (`1 Baris = 1 Pinjaman Berjalan`), merender label jenis pinjaman & tenor di bawah nama anggota, mengarahkan tombol aksi buku bantu ke pinjaman spesifik, serta mengonsolidasi seluruh proyeksi dan kepatuhan angsuran secara presisi.
**Depends on:** Phase 76

**Plans:**
- [x] Plan 77.1: Restructure Loan Matrix Data Contract (Per-Loan Rows)
- [x] Plan 77.2: Render Multi-Loan Rows and Update Statistics in UI & Modal
- [x] Plan 77.3: Static Verification & Build Integrity

**Deliverables:**
- Penyesuaian query dan struktur data pada `src/services/loanMatrixService.ts` untuk menghasilkan baris per pinjaman unik
- Penyajian multi-baris pinjaman dengan badge jenis pinjaman dan tenor di `src/pages/admin/LoanMatrix.tsx`
- Integrasi peninjauan buku bantu pinjaman spesifik di `src/components/loans/LoanScheduleModal.tsx`
- Unit testing komprehensif pada `loanMatrixService.test.ts` & `LoanMatrix.test.tsx` serta verifikasi build produksi

---

### Phase 78: Migrasi Transaksi Multi-Tabel POS ke Atomic RPC Supabase
**Status:** ✅ Complete
**Objective:** Mengeliminasi technical debt eksekusi checkout POS bertahap dari client-side dengan membungkus seluruh mutasi (validasi stok, insert sales, insert sale_items, pengurangan stok products, pemotongan deposit_transactions simpanan belanja, dan pencatatan cash_flow) ke dalam fungsi atomic PostgreSQL RPC `process_pos_checkout` dengan blok transaksi ACID.
**Depends on:** Phase 77

**Plans:**
- [x] Plan 78.1: Create Atomic Checkout PostgreSQL RPC
- [x] Plan 78.2: Types & Client-Side Refactoring in posCheckoutService.ts
- [x] Plan 78.3: Test Suite Alignment, Static Analysis & Build Verification

**Deliverables:**
- Berkas migrasi database `supabase/migrations/033_create_atomic_pos_checkout_rpc.sql` mendefinisikan RPC `process_pos_checkout`
- Antarmuka TypeScript `src/types/pos.ts` untuk payload dan respon transaksi RPC
- Refactor `src/services/posCheckoutService.ts` untuk memanggil `supabase.rpc('process_pos_checkout')`
- Penyelarasan pengujian unit pada `src/services/posCheckoutService.test.ts` dan verifikasi integritas build Vite

---

### Phase 79: Migrasi Transaksi Simpan Pinjam ke Atomic RPC Supabase (approveLoan & recordRepayment)
**Status:** ✅ Complete
**Objective:** Membungkus mutasi approval pinjaman (`approveLoan` beserta auto-generate jadwal angsuran `loan_schedules`) dan mutasi pencatatan angsuran (`recordRepayment` / `paySchedule` / `makePayment` beserta update jadwal, insert repayment, kalkulasi sisa hutang pinjaman, dan pembaruan status resign anggota) ke dalam fungsi PostgreSQL RPC atomik (`approve_loan_atomic` dan `record_loan_repayment_atomic`) dengan proteksi ACID dan baris berkunci `FOR UPDATE`.
**Depends on:** Phase 78

**Plans:**
- [x] Plan 79.1: Database Migration & Atomic Stored Functions (PostgreSQL)
- [x] Plan 79.2: Service Layer Refactoring & Compatibility Fallbacks in loanService.ts
- [x] Plan 79.3: Unit Testing Alignment, Static Analysis & Build Verification

**Deliverables:**
- File migrasi Supabase `supabase/migrations/043_create_atomic_loan_transactions_rpc.sql` mendefinisikan RPC `approve_loan_atomic` dan `record_loan_repayment_atomic`
- Refactor `src/services/loanService.ts` untuk memanggil RPC atomik dengan penanganan fallback jika RPC belum tersedia
- Rangkaian pengujian unit pada `src/services/loanService.test.ts` dan verifikasi integritas build Vite tanpa regresi

---

### Phase 80: Migrasi Restock Faktur Pembelian ke Atomic PostgreSQL RPC (create_purchase_invoice_atomic)
**Status:** ✅ Complete
**Objective:** Mengeliminasi technical debt pencatatan restock barang bertahap dari sisi klien (`catatRestockFaktur`) dengan membungkus seluruh mutasi (insert `purchases`, insert `purchase_items`, update stok & harga beli `products` dengan row locking `FOR UPDATE`, dan pencatatan jejak audit `audit_logs`) ke dalam fungsi atomic PostgreSQL RPC `create_purchase_invoice_atomic` dengan proteksi ACID menyeluruh.
**Depends on:** Phase 79

**Plans:**
- [x] Plan 80.1: Database Migration & Atomic Stored Function (PostgreSQL)
- [x] Plan 80.2: Service Layer Refactoring & Compatibility Fallbacks in koperasiService.ts
- [x] Plan 80.3: Unit Testing Alignment, Static Analysis & Build Verification

**Deliverables:**
- File migrasi Supabase `supabase/migrations/044_create_atomic_purchase_invoice_rpc.sql` mendefinisikan RPC `create_purchase_invoice_atomic`
- Refactor `catatRestockFaktur` di `src/services/koperasiService.ts` untuk memanggil RPC atomik dengan fallback kompatibilitas
- Rangkaian pengujian unit di `src/services/koperasiService.test.ts` / `src/services/purchaseService.test.ts` dan build Vite tanpa regresi

---

### Phase 81: Modularisasi & Pemisahan Monolith koperasiService.ts ke Domain Services Terpisah
**Status:** ✅ Complete
**Objective:** Mengeliminasi technical debt file monolitik berukuran raksasa (`koperasiService.ts` > 1.700 baris) dengan memecahnya ke dalam modul domain mandiri (`memberService.ts`, `purchaseInvoiceService.ts`, `depositManagementService.ts`) serta mempertahankan `koperasiService.ts` sebagai facade re-export yang backwards-compatible tanpa regresi pada 32+ file pemanggil.
**Depends on:** Phase 80

**Plans:**
- [x] Plan 81.1: Extract Purchase Invoice & Restock Domain to purchaseInvoiceService.ts
- [x] Plan 81.2: Extract Deposit Management & Commitments to depositManagementService.ts
- [x] Plan 81.3: Consolidate Member Domain & Turn koperasiService.ts into Backwards-Compatible Facade

**Deliverables:**
- Layanan domain `src/services/purchaseInvoiceService.ts` untuk faktur pembelian dan mutasi restock barang
- Layanan domain `src/services/depositManagementService.ts` untuk jenis simpanan, komitmen bulanan, dan mutasi saldo
- Layanan domain `src/services/memberService.ts` menampung seluruh fungsionalitas CRUD anggota dan migrasi chunked
- Refactor `src/services/koperasiService.ts` menjadi fasad agregator yang ramping dan backward-compatible
- Verifikasi unit test (907+ tests) dan build bundler Vite tanpa regresi

---

### Phase 82: Dinamisasi Ambang Batas Minimum Sisa THP Pengajuan Pinjaman via Menu Pengaturan
**Status:** ✅ Complete
**Objective:** Menjadikan batas minimum sisa THP pada simulasi dan validasi pengajuan pinjaman bersifat dinamis sesuai keputusan RAT dengan menyediakan form konfigurasi di menu Pengaturan (`/admin/pengaturan`), persistensi database & offline fallback di `settingsService.ts` / `loanService.ts`, serta konsumsi otomatis di halaman `/admin/pengajuan-pinjaman`.
**Depends on:** Phase 81

**Plans:**
- [x] Plan 82.1: Persistence Layer & Database Migration for Dynamic Minimum THP Setting
- [x] Plan 82.2: Add Minimum THP Configuration Box in Pengaturan Page
- [x] Plan 82.3: Bind Dynamic Threshold to Pengajuan Pinjaman & Verification

**Deliverables:**
- File migrasi `supabase/migrations/045_add_min_remaining_thp_to_koperasi_profile.sql`
- Layanan pembacaan & penyimpanan `getLoanSettings()` dan `updateLoanSettings()` di `src/services/settingsService.ts`
- Kartu konfigurasi Kebijakan Kelayakan Pinjaman (Keputusan RAT) di `src/pages/admin/PengaturanKoperasi.tsx`
- Pengikatan ambang batas dinamis ke panel simulasi dan kelayakan pengajuan di `src/pages/admin/PengajuanPinjaman.tsx`
- Rangkaian pengujian unit dan verifikasi build tanpa regresi

---

### Phase 83: Implementasi Input Fleksibel dan Modal Konfirmasi Ketik Teks untuk Perubahan Batas Minimum THP
**Status:** ✅ Complete
**Objective:** Menghapus batasan step kaku peramban pada input Batas Minimum Sisa THP di halaman Pengaturan Koperasi, serta menerapkan pengaman tingkat tinggi berupa Modal Konfirmasi Tindakan Kritis dengan kewajiban mengetik frasa 'SETUJU' dan perbandingan nominal sebelum disimpan ke database.
**Depends on:** Phase 82

**Plans:**
- [x] Plan 83.1: Remove Rigid Step Constraint on Minimum THP Input
- [x] Plan 83.2: Build Type-to-Confirm Modal for Strategic Threshold Changes
- [x] Plan 83.3: Unit Testing, Static Verification & Production Build

**Deliverables:**
- Atribut input fleksibel (`step="any"`, `min="0"`) pada field `minRemainingThp` di `src/pages/admin/PengaturanKoperasi.tsx`
- Modal dialog konfirmasi tindakan kritis dengan validasi ketik kata `SETUJU` dan komparasi nilai lama vs baru
- Suite pengujian unit Vitest dan kelulusan build produksi Vite tanpa error

---

### Phase 84: Perbaiki Identitas Anggota dan Label Jenis Simpanan pada Laporan Penarikan (/admin/laporan-penarikan)
**Status:** ✅ Complete
**Objective:** Memperbaiki resolusi identitas anggota (Nama, NRP) dan akurasi nama jenis simpanan (Simpanan Belanja Bulanan) pada laporan penarikan simpanan (`/admin/laporan-penarikan`), mengintegrasikan cross-lookup ke tabel sales untuk transaksi belanja kasir POS, dan menyelaraskan filter dropdown jenis simpanan.
**Depends on:** Phase 83

**Plans:**
- [x] Plan 84.1: Fix Database Join and Fallback Mapping in withdrawalReportService.ts
- [x] Plan 84.2: Align UI Table and Filter Dropdowns in LaporanPenarikanSimpanan.tsx
- [x] Plan 84.3: Static Verification, Full Test Suite, and Production Build

**Deliverables:**
- Resolusi identitas anggota dari `member_deposits` dan tabel `sales` (fallback transaksi POS `INV-...`)
- Label dan badge jenis simpanan dinamis yang akurat ("Simpanan Belanja Bulanan") tanpa fallback kaku "Simpanan Sukarela"
- Penyelarasan opsi dropdown filter jenis simpanan dan tampilan tabel buku besar
- Validasi pengujian unit Vitest dan kelulusan build produksi Vite 0 error

---

### Phase 85: Implementasi Fitur Pengajuan, Approval, dan Eksekusi Pencairan Massal Simpanan Lebaran (/admin/penarikan-simpanan)
**Status:** ✅ Complete
**Objective:** Mengimplementasikan alur lengkap pencairan massal simpanan lebaran secara terpadu di `/admin/penarikan-simpanan`, meliputi tabel siklus persistensi dan fungsi PostgreSQL RPC atomik, service layer simulasi nominatif, antarmuka tab navigasi dan modal konfirmasi ketik teks 'CAIRKAN LEBARAN', serta penguncian cut-off pada mesin matriks simpanan agar siklus baru dimulai murni dari Rp 0.
**Depends on:** Phase 84

**Plans:**
- [x] Plan 85.1: Database Migration for Batch Cycles and Atomic RPC
- [x] Plan 85.2: Service Layer for Bulk Simulation, Draft, and Execution
- [x] Plan 85.3: UI Tab in /admin/penarikan-simpanan & Type-to-Confirm Modal
- [x] Plan 85.4: Protect Matrix Ledger from Leaking Old Balances
- [x] Plan 85.5: Static Verification, Full Test Suite, and Production Build

**Deliverables:**
- Migration file `046_create_lebaran_disbursement_cycles.sql` berisi tabel `lebaran_disbursement_cycles` dan RPC `execute_bulk_lebaran_disbursement`
- Service layer `bulkWithdrawalService.ts` beserta unit test komprehensif
- Tab baru "Pencairan Massal Simpanan Lebaran" dan modal konfirmasi ketik teks pada `PenarikanSimpanan.tsx`
- Penyelarasan mesin alokasi simpanan `savingsMatrixService.ts` berbasis cut-off pencairan terakhir
- Kelulusan pengujian statis TypeScript, rangkaian test Vitest, dan build produksi Vite

---

### Phase 86: Dinamisasi Dropdown Filter Jenis Simpanan dari Master Database Supabase pada Laporan Penarikan
**Status:** ✅ Complete
**Objective:** Mengintegrasikan pemuatan jenis simpanan dinamis dari tabel master `public.deposit_types` di Supabase ke dalam dropdown filter pada halaman Laporan Penarikan Simpanan (`/admin/laporan-penarikan`), menyelaraskan service layer kueri buku besar mutasi dan filter pencairan terminasi, serta memverifikasi build Vite dan suite pengujian.
**Depends on:** Phase 85

**Plans:**
- [x] Plan 86.1: Service Layer Dynamic Deposit Types Fetcher and Query Alignment
- [x] Plan 86.2: Bind Dynamic Combo Box in Laporan Penarikan Page
- [x] Plan 86.3: Static Verification, Full Test Suite, and Production Build

**Deliverables:**
- Fungsi `getWithdrawableDepositTypes()` di `src/services/withdrawalReportService.ts` yang memuat data master simpanan Supabase
- Penyelarasan filter kueri mutasi buku besar untuk kode simpanan dinamis serta penanganan mutasi terminasi keanggotaan
- Dropdown select jenis simpanan dinamis di `src/pages/admin/LaporanPenarikanSimpanan.tsx` tanpa opsi hardcoded usang "Simpanan Sukarela"
- Unit test terupdate di `withdrawalReportService.test.ts` dan `LaporanPenarikanSimpanan.test.tsx`
- Kelulusan pengujian statis TypeScript, rangkaian test Vitest, dan build produksi Vite

---

### Phase 87: Pembakuan Tenor Kelipatan 6 Bulan pada Form Pengajuan Pinjaman Baru
**Status:** ✅ Complete
**Objective:** Memperbarui algoritma pembentukan opsi tenor pinjaman pada dropdown Pengajuan Pinjaman Baru (`/admin/pengajuan-pinjaman` di `src/pages/admin/PengajuanPinjaman.tsx`) agar dibakukan dengan termin kelipatan 6 bulan (6, 12, 18, 24, dst. sampai batas maksimal jenis pinjaman) dan mereset nilai tenor jika tidak sesuai kelipatan, serta memverifikasi dengan unit test dan build produksi.
**Depends on:** Phase 86

**Plans:**
- [x] Plan 87.1: Wave 1 - Implement Multiples of 6 Months Tenor Logic & Update Tests
- [x] Plan 87.2: Wave 2 - Static Analysis, Vitest Suite & Build Verification

**Deliverables:**
- Logika pembangkit tenor kelipatan 6 bulan pada `calculateAvailableTenors` di `src/pages/admin/PengajuanPinjaman.tsx`
- Reset tenor otomatis saat beralih jenis pinjaman jika tenor tidak ada dalam daftar kelipatan
- Pembaruan unit test di `src/pages/admin/PengajuanPinjaman.test.tsx`
- Validasi statis TypeScript dan kelulusan build produksi Vite 0 error

---

### Phase 88: Tambahkan Baris Simpanan Pokok Bersyarat pada Template dan Parser Update Massal Bulanan (/admin/batch-update)
**Status:** ✅ Complete
**Objective:** Memperbarui generator file template Excel pada menu Update Massal Bulanan (`src/services/batchUpdateService.ts` dan `src/pages/admin/BatchUpdater.tsx`) agar memeriksa status pelunasan Simpanan Pokok masing-masing anggota aktif. Jika belum lunas, sertakan baris POKOK bersyarat dengan sisa kekurangan. Selaraskan juga parser dan eksekusi batch update agar mutasi POKOK dialokasikan dan dicatat dengan benar ke rekening simpanan pokok anggota terkait di `deposit_transactions`.
**Depends on:** Phase 87

**Plans:**
- [x] Plan 88.1: Wave 1 - Conditional Pokok Injection in Template Generator
- [x] Plan 88.2: Wave 2 - Support POKOK Code in Batch Import and Review Parser
- [x] Plan 88.3: Wave 3 - Comprehensive Unit Testing, Static Analysis & Build Verification

**Deliverables:**
- Injeksi kondisional baris Simpanan Pokok pada pembuat template Excel di `src/services/batchUpdateService.ts`
- Penanganan kode 'POKOK' pada parser file Excel dan pencatatan transaksi ke `deposit_transactions`
- Styling badge identitas baris POKOK pada tabel Review & Konfirmasi di `src/pages/admin/BatchUpdater.tsx`
- Suite pengujian unit Vitest, validasi tipe statis TypeScript, dan verifikasi build produksi Vite exit code 0

---

### Phase 89: Filter Kondisional Baris Simpanan Pokok pada Generator Template Update Massal Bulanan
**Status:** ✅ Complete
**Objective:** Menerapkan pengecekan pelunasan Simpanan Pokok seumur hidup yang ketat (*strict lifetime settlement check*) pada generator data template Excel `generateSavingsBatchTemplate` di `src/services/batchUpdateService.ts`. Memastikan baris dengan kode simpanan "POKOK" hanya dicantumkan bagi anggota yang akumulasi pembayaran Simpanan Pokoknya belum mencapai tarif resmi aktif (< Rp 10.000 / tarif aktif), dan diabaikan bagi anggota yang sudah lunas (hanya menyisakan WAJIB, LEBARAN, dan BELANJA).
**Depends on:** Phase 88

**Plans:**
- [x] Plan 89.1: Wave 1 - Filter Out Paid Principal Savings from Template Export
- [x] Plan 89.2: Wave 2 - Static Analysis & Build Verification

**Deliverables:**
- Pengecekan ketat ambang batas tarif aktif Simpanan Pokok (`savings_rate_tiers` / `deposit_types` / fallback Rp 10.000)
- Akumulasi pembayaran Simpanan Pokok seumur hidup per anggota dengan penyaringan baris POKOK presisi
- Pembuatan 3 baris simpanan rutin (WAJIB, LEBARAN, BELANJA) untuk setiap anggota
- Validasi statis TypeScript, unit test Vitest, dan build produksi Vite exit code 0

---

### Phase 90: Implementasi Tombol Reset Transaksi Keuangan pada Laporan Keuangan Terpadu (/admin/laporan-keuangan)
**Status:** ✅ Complete
**Objective:** Menambahkan tombol "Reset Transaksi Keuangan" pada bilah kontrol/filter halaman `/admin/laporan-keuangan` (`LaporanKeuangan.tsx`). Fitur ini mengosongkan seluruh riwayat arus kas masuk dan keluar secara atomik tanpa merusak master data anggota maupun stok produk via RPC `reset_financial_transactions` dengan konfirmasi verifikasi teks "RESET KAS KEUANGAN".
**Depends on:** Phase 89

**Plans:**
- [x] Plan 90.1: Wave 1 - Database Migration for Atomic Financial Reset RPC
- [x] Plan 90.2: Wave 2 - Service Layer & UI Modal Implementation
- [x] Plan 90.3: Wave 3 - Static Analysis & Build Verification

**Deliverables:**
- Migrasi RPC PostgreSQL `reset_financial_transactions(p_admin_id uuid)`
- Lapisan service `cashFlowService.ts` dan unit test `cashFlowService.test.ts`
- Tombol reset dan dialog modal bahaya dengan validasi teks "RESET KAS KEUANGAN" di `LaporanKeuangan.tsx`
- Refetch metrik kartu Kas Masuk, Kas Keluar, Saldo Kas Brankas, dan tabel mutasi seketika
- Pengujian unit Vitest dan build produksi Vite bersih (exit code 0)

---

### Phase 91: Tambahkan Kolom Saldo Awal Terbayar Pra-Tahun pada Matriks Pinjaman (/admin/loan-matrix)
**Status:** ✅ Complete
**Objective:** Menambahkan kolom ringkasan saldo awal hutang terbayar pada tabel `/admin/loan-matrix` (`LoanMatrix.tsx`) di antara kolom "ANGGOTA" dan kolom bulan "JAN". Merangkum total pinjaman yang sudah terbayar pada akhir tahun sebelumnya (sebelum 1 Januari tahun terpilih), total pokok, dan sisa hutang yang menjadi saldo awal tahun berjalan.
**Depends on:** Phase 90

**Plans:**
- [x] Plan 91.1: Wave 1 - Calculate Prior-Year Repayments in loanMatrixService.ts
- [x] Plan 91.2: Wave 2 - Render Saldo Pra-Tahun Column in LoanMatrix.tsx
- [x] Plan 91.3: Wave 3 - Static Analysis & Production Build Verification

**Deliverables:**
- Field `priorYearPaid` dan `priorYearRemaining` pada `LoanMatrixMember` di `loanMatrixService.ts`
- Kolom "Saldo Pra Jan-XX (Akumulasi Lampau)" dengan rincian Pokok, Lunas, dan Sisa di `LoanMatrix.tsx`
- Penyesuaian `colSpan` tabel matriks pinjaman
- Unit test Vitest dan build produksi Vite bersih (exit code 0)

---

### Phase 92: Perbaiki Bug Double Negation pada Perhitungan Net Settlement Kliring Anggota Keluar (/admin/clearance)
**Status:** ✅ Complete
**Objective:** Memperbaiki bug double negation pada perhitungan hak bersih anggota keluar di `/admin/clearance` (`SettlementClearance.tsx` dan `settlementService.ts`). Normalisasi total kewajiban pinjaman menjadi nilai positif absolut, cegah formula `total_hak - (-total_kewajiban)`, dan tampilkan status Surplus vs Defisit secara akurat.
**Depends on:** Phase 91

**Plans:**
- [x] Plan 92.1: Wave 1 - Normalisasi Nilai Kewajiban & Perbaikan Formula Net Settlement
- [x] Plan 92.2: Wave 2 - Static Check & Production Build Verification

**Deliverables:**
- Migrasi database `046_fix_member_loan_settlement_balance.sql`
- Normalisasi absolut nilai kewajiban pinjaman dan perbaikan formula `net_settlement` di `settlementService.ts`
- Unit test `settlementService.test.ts`
- Tampilan kartu ringkasan, badge surplus/defisit, rincian tabel pinjaman, modal konfirmasi, dan lembar PDF cetak di `SettlementClearance.tsx`, `ClearanceActionModal.tsx`, dan `ClearancePrintTemplate.tsx`
- Build produksi Vite dan validasi TypeScript bersih (exit code 0)

---

### Phase 93: Perbaiki Cetak Lembar Settlement Kliring: 1 Halaman Ukuran F4 & Pertahankan Data Anggota Aktif
**Status:** ✅ Complete
**Objective:** Memperbaiki pencetakan lembar settlement kliring di `/admin/clearance` (`SettlementClearance.tsx` dan `ClearancePrintTemplate.tsx`) agar pas 1 halaman penuh ukuran F4/Folio (215mm x 330mm) tanpa terpotong tanda tangan di halaman kedua, serta meniadakan destructive DOM mutation & page reload (`window.location.reload()`) sehingga data anggota aktif (`selectedMember`) tidak hilang/reset saat print preview dibatalkan atau selesai dicetak.
**Depends on:** Phase 92

**Plans:**
- [x] Plan 93.1: Wave 1 - Non-Destructive Print Trigger & Optimasi CSS 1 Halaman Ukuran F4
- [x] Plan 93.2: Wave 2 - Static Analysis & Build Verification

**Deliverables:**
- Penanganan cetak non-destruktif di `SettlementClearance.tsx` tanpa reload halaman dan tanpa modifikasi `document.body.innerHTML`
- Tombol cetak dengan `type="button"` dan perlindungan `selectedMember`
- Konfigurasi `@page` ukuran kertas F4 (215mm x 330mm) dan padding/margin kompak pada `ClearancePrintTemplate.tsx`
- Aturan `break-inside: avoid` pada blok tanda tangan agar tidak terlempar ke halaman kedua
- Pemeriksaan tipe statis TypeScript dan build produksi Vite bersih (exit code 0)

---

### Phase 94: Sinkronisasi Otomatis Pelunasan Jadwal Angsuran saat Kliring Pengunduran Diri Anggota
**Status:** ✅ Complete
**Objective:** Memastikan proses kliring pengunduran diri anggota di `/admin/clearance` secara atomik melunaskan seluruh sisa jadwal angsuran di `loan_schedules`, mencatat pelunasan kliring di `loan_repayments`, menyetel `loans.sisa_pinjaman = 0` dan `status = 'completed'`, serta menyelaraskan rendering tooltip sisa angsuran dan kepatuhan 100% pada `/admin/loan-matrix` untuk pinjaman berstatus selesai.
**Depends on:** Phase 93

**Plans:**
- [x] Plan 94.1: Wave 1 - Auto-Settle All Loan Schedules in Clearance Execution
- [x] Plan 94.2: Wave 2 - Loan Matrix Tooltip Fallback & Completed Loan Alignment
- [x] Plan 94.3: Wave 3 - Automated Test Suite, Static Analysis & Production Build Verification

**Deliverables:**
- Otomatisasi pelunasan seluruh sisa jadwal angsuran (`loan_schedules`) saat eksekusi kliring di `settlementService.ts`
- Pencatatan mutasi pelunasan kliring (`POTONG_SIMPANAN_KLIRING`) pada `loan_repayments`
- Pembaruan status pinjaman menjadi `completed` dan `sisa_pinjaman = 0`
- Migrasi Supabase RPC `047_settle_loan_schedules_on_clearance.sql` untuk integritas transaksi di tingkat basis data
- Penyelarasan tooltip sel jadwal pinjaman di `LoanMatrix.tsx` menjadi "Sisa Angsuran: Rp 0 (Lunas)" berwarna hijau untuk pinjaman selesai
- Verifikasi static analysis `tsc --noEmit` dan build produksi Vite selesai 100%

---

### Phase 96: Implementasi Konsolidasi & Simulasi Tenor Angsuran Bon Toko di Kasir POS & Buku Bantu Angsuran Bon Toko
**Status:** ✅ Complete
**Objective:** Menampilkan total bon toko belum lunas sebelumnya, pilihan tenor pelunasan potong gaji (`1, 2, 3, 6, 12 Bulan` atau `Custom`) yang otomatis mengambil alih tenor sebelumnya, serta simulasi angsuran potong gaji per bulan di kasir POS (`/admin/kasir`), menyimpan rencana & jadwalnya di tabel terpisah (`store_credit_installment_plans` & `store_credit_schedules`) tanpa menyentuh `public.loans` maupun `/admin/loan-matrix`, dan menyediakan Buku Bantu Angsuran Bon Toko pada `/admin/buku-besar-bon-toko`.
**Depends on:** Phase 95

**Plans:**
- [x] Plan 96.1: Wave 1 - Dedicated Store Credit Installment Tables (`052_create_store_credit_installments.sql`)
- [x] Plan 96.2: Wave 2 - Unpaid Store Credit Lookup, Tenor Takeover Engine & POS Checkout Integration
- [x] Plan 96.3: Wave 3 - Unpaid Balance, Tenor Selector & Simulation Box in POS `SplitPaymentModal`
- [x] Plan 96.4: Wave 4 - `StoreCreditScheduleModal` & Billing Tab in `/admin/buku-besar-bon-toko` + Full Verification

**Deliverables:**
- Migrasi Supabase `supabase/migrations/052_create_store_credit_installments.sql` (`store_credit_installment_plans` & `store_credit_schedules`)
- Layanan konsolidasi, takeover tenor, dan penagihan jadwal angsuran bon toko di `src/services/storeCreditLedgerService.ts`
- Integrasi rencana angsuran bon toko saat checkout POS pada `src/services/posCheckoutService.ts` dan `src/pages/pos/index.tsx`
- Panel sisa bon belum lunas, pilihan tenor `1, 2, 3, 6, 12 Bln` + `Custom`, dan simulasi potong gaji pada `src/components/pos/SplitPaymentModal.tsx`
- Tab Jadwal Angsuran Bon Toko dan modal `src/components/pos/StoreCreditScheduleModal.tsx` pada `src/pages/admin/BukuBesarBonToko.tsx`
- Verifikasi suite unit test Vitest, `npx tsc --noEmit`, dan `npm run build`

---

### Phase 97: Otomatisasi Pencatatan Kwitansi Per Periode & Validasi Tanggal/Status Saat Import Excel Saldo Awal Pinjaman serta Sinkronisasi Data Existing
**Status:** ✅ Complete
**Objective:** Mencegah terulangnya ketidaksinkronan antara `/admin/laporan-pinjaman-lunas`, `/admin/loan-matrix`, dan `/admin/laporan-keuangan` (tab **Estimasi SHU Berjalan**) dengan memastikan guard tanggal pembayaran `<= today` saat impor Excel Saldo Awal Pinjaman (`syncInitialLoanBalances` di `src/services/loanService.ts`), melakukan backfill idempoten `loan_repayments` (`SALDO_AWAL_MIGRASI`) tanpa *double counting* ke `cash_flow` serta guard tanggal lunas `<= today` pada `src/services/paidOffLoansReportService.ts`, dan menerapkan paginasi penuh (`fetchAllPaginatedSafe`) pada `getShuEstimation` di `src/pages/admin/laporan-keuangan/index.tsx`.
**Depends on:** Phase 96

**Plans:**
- [x] Plan 97.1: Wave 1 - Guard Tanggal Pembayaran (`<= today`) & Invarian Status/Kwitansi pada `syncInitialLoanBalances` (`src/services/loanService.ts`)
- [x] Plan 97.2: Wave 2 - Backfill Idempoten Kwitansi Migrasi (Tanpa `cash_flow`), Pembersihan Gelondongan & Guard `paidOffDate <= today` (`src/services/paidOffLoansReportService.ts`)
- [x] Plan 97.3: Wave 2 - Paginasi Penuh (`fetchAllPaginatedSafe`) & ID Chunking pada `getShuEstimation` (`src/pages/admin/laporan-keuangan/index.tsx`)
- [x] Plan 97.4: Wave 3 - Verifikasi Terpadu Vitest, `tsc --noEmit`, dan `npm run build`

**Deliverables:**
- Pembatasan tanggal `payment_date` & `cash_flow.created_at` maksimal hari ini (`<= today`) pada `src/services/loanService.ts` + regression test di `src/utils/initialLoansParser.test.ts`
- Backfill idempoten ber-lock untuk `loan_repayments` (`SALDO_AWAL_MIGRASI`), pembersihan baris gelondongan `SALDO_AWAL`, dan pembatasan `paidOffDate <= today` di `src/services/paidOffLoansReportService.ts` + test di `src/pages/admin/LaporanPinjamanLunas.test.tsx`
- Paginasi penuh `fetchAllPaginatedSafe` dan ID chunking di `src/pages/admin/laporan-keuangan/index.tsx` (`getShuEstimation`) + test di `src/pages/admin/laporan-keuangan/index.test.tsx`

---

### Phase 98: Implementasi Tutup Bulan Berjenjang (Roll-Forward Monthly Closing & Per-Member Snapshot) serta Lampiran Daftar Anggota pada PDF Berita Acara Bulanan
**Status:** ✅ Complete
**Objective:** Mengubah sistem **Rekap Akhir Bulan & Berita Acara Rapat Pengurus** (`/admin/tutup-bulan`) dan kompilasi laporan keuangan agar bekerja secara **berjenjang bulan demi bulan (*Incremental Roll-Forward*)** layaknya pembukuan estafet manual, tanpa mengotori `public.audit_logs`:
1. **Tabel Snapshot Bulanan per Anggota (`public.monthly_member_summaries`)**: Membuat migrasi SQL untuk `public.monthly_member_summaries` (`UNIQUE (fiscal_year, period_month, member_id)`) yang merekam saldo awal, mutasi masuk/keluar bulan berjalan, dan saldo akhir per anggota untuk 4 jenis simpanan (`Pokok`, `Wajib`, `Belanja`, `Lebaran`), sisa piutang pinjaman, sisa piutang bon toko, serta akumulasi kontribusi belanja & margin angsuran (`YTD`) untuk perhitungan SHU RAT; serta mendukung aturan anggota `RESIGNED` (direkam di bulan pengunduran diri dengan mutasi kliring dan saldo akhir Rp 0 agar seimbang dengan Kas Keluar, lalu tidak dibawa lagi di bulan `M+1` dst. bila bersaldo Rp 0 dan tanpa mutasi).
2. **Mekanisme Estafet Bulan demi Bulan (*Roll-Forward*), Validasi Urutan & Soft Archive Cascade Refresh**: Saat mengesahkan bulan `M`, mengambil Saldo Akhir Bulan `M-1` dari `monthly_closings` & `monthly_member_summaries` sebagai Saldo Awal Bulan `M` (atau Desember `fiscalYear - 1` untuk Januari dengan reset `ytd_*` SHU ke `0`, atau kalkulasi pra-bulan pertama bila belum ada arsip), lalu hanya mengagregasi transaksi di dalam bulan `M`; memvalidasi urutan bulan (jika sudah ada arsip `< M` pada `fiscalYear` namun `M-1` belum disahkan -> tolak dengan pesan `"Harap sahkan Rekap Akhir Bulan [Nama Bulan M-1] terlebih dahulu agar estafet saldo awal berurutan."`); menyimpan batch (chunk 250 baris) ke `monthly_closings` & `monthly_member_summaries` **tanpa menulis entri apa pun ke `public.audit_logs`**; serta melakukan *Soft Archive Cascade Refresh* berantai ke bulan-bulan `M+1..12` yang sudah disahkan bila bulan lama diperbarui.
3. **Panel Rincian Anggota & Ekspor Excel di `/admin/tutup-bulan`**: Menambahkan kartu/tabel **Rincian Posisi Keuangan per Anggota Akhir Bulan** (dengan pencarian NRP/Nama, paginasi `10 / 25 / 50 / 100`, badge status `Aktif` / `Keluar / Kliring`, baris `TOTAL SELURUH ANGGOTA`) serta tombol **Ekspor Excel (.xlsx)** multi-sheet (`Ringkasan Neraca & SHU` & `Rincian Per Anggota`) menggunakan `exceljs`.
4. **Lampiran Halaman 2 dst. pada PDF Berita Acara Bulanan (`monthlyClosingPdfExporter.ts`)**: Memperluas generator PDF `Berita-Acara-Rekap-Bulanan-YYYY-MM.pdf` agar mempertahankan Halaman 1 utuh dan menambahkan Lampiran Halaman 2 dst. (**Daftar Rincian Posisi Keuangan per Anggota** dengan `showHead: 'everyPage'`, 11 kolom, baris `TOTAL` klop 100% dengan Halaman 1, dan footer `Halaman X dari Y`), serta meneruskan `memberSummaries` dari tombol cetak utama maupun tombol unduh PDF arsip 12 bulan.
5. **Pemanfaatan Snapshot Terakhir pada `/admin/laporan-keuangan` & `/admin/tutup-buku`**: Memanfaatkan `monthly_closings` bulan `M-1` saat filter dimulai tanggal 1 bulan `M` di `/admin/laporan-keuangan` (dengan badge indikator sinkronisasi arsip), serta memanfaatkan `monthly_member_summaries` bulan tutup terakhir (Desember / terakhir disahkan) pada `/admin/tutup-buku` untuk referensi/percepatan pembagian SHU RAT (`closing_savings_total` untuk Jasa Modal & `ytd_shopping + ytd_loan_margin` untuk Jasa Usaha).
**Depends on:** Phase 97

**Plans:**
- [x] Plan 98.1: Wave 1 - Migrasi `20261130_create_monthly_member_summaries.sql` (tabel, indeks, RLS, trigger `updated_at`, 6 kolom YTD/opname pada `monthly_closings`) & kontrak TypeScript Phase 98
- [x] Plan 98.2: Wave 2 - Mesin Roll-Forward bulanan, sintesis kliring `RESIGNED`, rekonsiliasi pinjaman/bon toko, validasi urutan bulan, *Cascade Refresh*, penghapusan `audit_logs`, & unit tests (`src/services/monthlyClosingService.ts`)
- [x] Plan 98.3: Wave 3 - Lampiran Halaman 2+ Landscape 11 kolom, rekonsiliasi `TOTAL`, & footer `Halaman X dari Y` di `src/utils/monthlyClosingPdfExporter.ts` + unit tests
- [x] Plan 98.4: Wave 3 - Ekspor ExcelJS multi-sheet (`Ringkasan Neraca & SHU` + `Rincian Per Anggota`) di `src/utils/monthlyClosingExcelExporter.ts` + unit tests
- [x] Plan 98.6: Wave 3 - Integrasi saldo awal carry-forward `M-1` dari `monthly_closings`, guard mock defensif, & badge indikator sinkronisasi di `src/pages/admin/laporan-keuangan/index.tsx` + tests
- [x] Plan 98.5: Wave 4 - Panel tabel rincian per anggota (pencarian, paginasi `10/25/50/100`, baris `TOTAL`), tombol Ekspor Excel, reload cascade, & wiring `memberSummaries` ke kedua tombol PDF di `src/pages/admin/MonthlyClosing.tsx` + tests
- [x] Plan 98.7: Wave 4 - Integrasi snapshot `monthly_member_summaries` terakhir di `src/services/yearEndClosingService.ts`, badge snapshot & wiring pemanggil PDF ke-3 di `src/pages/admin/TutupBuku.tsx` + verifikasi penuh Vitest, `tsc --noEmit`, dan `npm run build`

**Deliverables:**
- Migrasi SQL `public.monthly_member_summaries` (indeks, RLS, trigger `updated_at`, dan kolom pelengkap `monthly_closings` bila diperlukan untuk estafet YTD akurat)
- Mesin *Roll-Forward* bulanan + *Cascade Refresh* + `getMonthlyMemberSummaries` di `src/services/monthlyClosingService.ts` tanpa menulis ke `audit_logs`
- Ekspor Excel multi-sheet (`src/utils/monthlyClosingExcelExporter.ts`) & tabel rincian anggota di `src/pages/admin/MonthlyClosing.tsx`
- Lampiran Halaman 2 dst. Daftar Rincian Posisi Keuangan per Anggota di `src/utils/monthlyClosingPdfExporter.ts`
- Integrasi carry-forward snapshot di `/admin/laporan-keuangan` (`src/pages/admin/laporan-keuangan/index.tsx`) & `/admin/tutup-buku` (`src/pages/admin/TutupBuku.tsx` / `src/services/yearEndClosingService.ts`)

---

### Phase 99: Pembatasan Pembayaran Simpanan Baru via "Centang Semua s/d Bulan Ini", Penghapusan Aksi Cepat Modal, dan Penguncian Checkbox Kosong pada `/admin/compliance-matrix`
**Status:** ✅ Complete
**Objective:** Menyeragamkan dan mengamankan alur pencatatan pembayaran simpanan rutin pada halaman **Matriks Tracking Pembayaran Simpanan Tahunan** (`/admin/compliance-matrix`) dan modal **Buku Besar Matriks Simpanan (Checkbox Grid)** (`src/components/compliance/SavingsLedgerMatrixModal.tsx`) agar:
1. Seluruh penambahan setoran simpanan baru/massal dilakukan terpusat melalui tombol **"Centang Semua s/d Bulan Ini"** pada toolbar utama `/admin/compliance-matrix`.
2. Bilah aksi cepat massal (**"Centang Semua s/d Bulan Ini"** & **"Batal Centang Semua"**) di sisi kanan tab modal **Buku Besar Matriks Simpanan** dihapus, sementara ketiga tab jenis simpanan (`Simpanan Wajib`, `Simpanan Belanja`, `Simpanan Lebaran`) tetap berfungsi normal.
3. Checkbox bulanan di dalam grid modal bersifat **satu arah (uncheck-only)**: checkbox terbayar (`checked === true`) tetap aktif untuk membatalkan setoran, sedangkan checkbox kosong (`checked === false`) terkunci (`disabled`, `cursor-not-allowed opacity-50`) dengan tooltip panduan; ketika setoran dibatalkan (`true` → `false`), sel tersebut seketika terkunci (`disabled`).
4. Sub-label `"Setoran Rutin"` diperbarui menjadi `"Klik centang untuk batal bayar"` dan catatan kaki modal diperbarui agar mengarahkan penambahan setoran ke tombol **"Centang Semua s/d Bulan Ini"** di halaman utama Matriks Simpanan.
**Depends on:** Phase 98

**Plans:**
- [x] Plan 99.1: Wave 1 - Hapus bilah aksi cepat modal, kunci checkbox kosong (`disabled={!isChecked}`), perbarui teks panduan pada `SavingsLedgerMatrixModal.tsx`, perbarui unit test `SavingsLedgerMatrixModal.test.tsx`, serta verifikasi `tsc --noEmit` & `npm run build`

**Deliverables:**
- Pembaruan `src/components/compliance/SavingsLedgerMatrixModal.tsx` (hapus aksi cepat modal, aturan checkbox satu arah uncheck-only, pembaruan sub-label & catatan kaki)
- Pembaruan & penambahan unit test di `src/components/compliance/SavingsLedgerMatrixModal.test.tsx`
- Verifikasi toolbar utama **"Centang Semua s/d Bulan Ini"** di `src/pages/admin/ComplianceMatrix.tsx` tetap utuh dan build Vite lulus bersih

---

### Phase 100: Penyelarasan Tampilan Pasangan Ayat Jurnal (Debet & Kredit) pada Modal "Buka Bukti Jurnal & Buku Pembantu" di Detail Pinjaman serta Kwitansi Setoran
**Status:** ✅ Complete
**Objective:** Menyelaraskan seluruh bukti jurnal transaksi individual pada modal **Bukti Jurnal & Buku Pembantu** (`CashFlowReferenceModal.tsx` yang dibuka dari `LoanDetailModal.tsx`, `ApprovalPinjaman.tsx`, `LoanMatrix.tsx`, `DetailPinjaman.tsx`, dan `/admin/laporan-keuangan`) serta modal/cetak/PDF **Kwitansi Setoran** (`SetoranReceiptModal.tsx` pada `/admin/setoran`) agar menggunakan satu helper pemetaan akun Debet/Kredit tunggal (`src/utils/journalAccountMapper.ts`) yang 100% identik dengan tabel **Mutasi Arus Kas Terperinci** di `/admin/laporan-keuangan`:
1. **Utilitas Tunggal Pemetaan Akun Jurnal (`src/utils/journalAccountMapper.ts`)**: Menyatukan kamus akun Debet/Kredit untuk Setoran Simpanan (`Kas Brankas` vs `Kewajiban Simpanan Anggota (Hutang Bertambah)`), Angsuran Pinjaman Reguler (`Kas Brankas` vs `Piutang Pinjaman Anggota (Berkurang)`), Pelunasan Kompensasi Top-Up Pinjaman Lama (`Piutang Pinjaman Baru ({newLoanNumber})` / `Potongan Pencairan Pinjaman Baru` vs `Piutang Pinjaman Lama ({oldLoanNumber}) — Lunas Kompensasi`), Pencairan Pinjaman/Pembiayaan Barang penuh maupun split 3-baris Top-Up (`Piutang Pinjaman Baru` vs `Piutang Pinjaman Lama` + `Kas Brankas (Pencairan Bersih)`), serta Kwitansi Setoran multi-pos; menjaga `src/utils/cashFlowJournalMapping.ts` sebagai re-export kompatibel dan menghubungkannya ke `src/pages/admin/laporan-keuangan/index.tsx`.
2. **Pengayaan Metadata Top-Up pada `cashFlowAuditService.ts` & Tabel Ayat Jurnal Umum + PDF di `CashFlowReferenceModal.tsx` / `DetailPinjaman.tsx`**: Menampilkan kartu/tabel **Ayat Jurnal Umum (Double-Entry)** lengkap dengan kolom `Akun Pembukuan`, `Keterangan`, `Debet (Rp)`, `Kredit (Rp)`, baris `TOTAL` seimbang (`Total Debet === Total Kredit`), lencana hijau `BALANCE`, ekspor PDF bukti jurnal, serta tombol **Buka Bukti Jurnal & Buku Pembantu** pada halaman `DetailPinjaman.tsx` (`/admin/pinjaman/:id`).
3. **Blok Pasangan Ayat Jurnal pada Modal Pratinjau, Cetak, & PDF Kwitansi Setoran (`SetoranReceiptModal.tsx`)**: Menampilkan ringkasan pasangan Debet/Kredit seimbang untuk setiap kwitansi `KS...` (termasuk pembayaran gabungan Simpanan + Angsuran Pinjaman dalam satu kwitansi) baik pada tampilan layar/cetak (`window.print()`) maupun file PDF unduhan (`jsPDF` + `jspdf-autotable`).
**Depends on:** Phase 99

**Plans:**
- [x] Plan 100.1: Wave 1 - Ekstraksi `src/utils/journalAccountMapper.ts`, re-export kompatibel `cashFlowJournalMapping.ts`, wiring ke `laporan-keuangan/index.tsx`, pengayaan metadata top-up di `cashFlowAuditService.ts`, dan unit tests `journalAccountMapper.test.ts`
- [x] Plan 100.2: Wave 2 - Tabel Ayat Jurnal Umum (Debet/Kredit) seimbang + PDF di `CashFlowReferenceModal.tsx`, tombol buka bukti jurnal di `DetailPinjaman.tsx`, blok pasangan jurnal di `SetoranReceiptModal.tsx` (layar/print/PDF), unit tests, & verifikasi build penuh
- [x] Plan 100.3: Wave 3 (Gap Closure) - Sinkronkan assertion KPI grid 5 kolom di `laporan-keuangan/index.test.tsx` & luluskan seluruh suite verifikasi Phase 100

**Deliverables:**
- `src/utils/journalAccountMapper.ts` & `src/utils/journalAccountMapper.test.ts` (serta re-export di `src/utils/cashFlowJournalMapping.ts`)
- Wiring `src/pages/admin/laporan-keuangan/index.tsx` & pengayaan metadata top-up `src/services/cashFlowAuditService.ts`
- Pembaruan `src/components/finance/CashFlowReferenceModal.tsx` (tabel Ayat Jurnal Umum + `BALANCE` + unduh PDF bukti jurnal) & `src/pages/admin/DetailPinjaman.tsx`
- Pembaruan `src/components/setoran/SetoranReceiptModal.tsx` (blok Pasangan Ayat Jurnal Debet/Kredit di preview/print & PDF A5)
- Unit tests (`CashFlowReferenceModal.test.tsx`, `SetoranReceiptModal.test.tsx`, `DetailPinjaman.test.tsx`) & build Vite bersih

---

### Phase 105: Fase 5 — Pencabutan Total Dependensi Supabase, Sinkronisasi Migrasi D1 Cloud, dan Verifikasi Build Produksi SISKOP
**Status:** ✅ Complete
**Objective:** Menyelesaikan transisi penuh SISKOP menjadi aplikasi 100% mandiri di ekosistem Cloudflare (Pages + Pages Functions + D1) dengan memigrasikan 41 file produksi tersisa (beserta ~16 endpoint D1 baru & migrasi `0006_remaining_tables_and_views.sql`), membersihkan 64 file test dari mock `supabaseClient`, menghapus `src/lib/supabaseClient.ts` dan `@supabase/supabase-js`, merapikan `.env.example`/`.gitignore`, menyinkronkan seluruh migrasi ke `siskop-db --local` dan `--remote`, serta meluluskan penuh `tsc`, `vitest`, dan `npm run build`.
**Depends on:** Phase 104

**Plans:**
- [x] Plan 105.1: (Wave 1) D1 migration 0006, `/api/system-settings`, `/api/registers/next`, audit-logs `entity_id` filter, and `receiptGenerator` D1 refactor
- [x] Plan 105.2: (Wave 1) `/api/system/reset` and `/api/loans/revert-pending` endpoints plus `systemResetService`, `ApprovalPinjaman`, and `savingsWithdrawalService` migration
- [x] Plan 105.3: (Wave 2) `/api/deposits/rates` endpoint and `savingsRateService`, `depositManagementService`, and `savingsBillingService` migration
- [x] Plan 105.4: (Wave 2) `/api/deposits/lebaran-cycles` (+execute, +replay) endpoints and `bulkWithdrawalService`, `BulkLebaranTab`, and `penarikan-simpanan` migration
- [x] Plan 105.5: (Wave 2) `voluntarySavingsService`, `VoluntaryWithdrawalModal`, and `RekeningKoranSimpanan` migration plus `CycleRecipients`/`LebaranDates` test cleanup
- [x] Plan 105.6: (Wave 2) `DELETE /api/deposits/transactions` and clean-overwrite import modes plus `complianceService` and `savingsMatrixService` migration
- [x] Plan 105.7: (Wave 3) `savingsMatrixExporter`, `ComplianceMatrix` page, and `SavingsLedgerMatrixModal` migration with paired tests
- [x] Plan 105.8: (Wave 3) `/api/reports/members-export` endpoint and `memberService`, `initialSavingsParser`, `initialLoansParser`, `MemberLedgerModal`, and `MemberMigrationDetailModal` migration
- [x] Plan 105.9: (Wave 3) `/api/members/migrate` endpoint and `memberExcelService`, `batchUpdateService`, `setoranService`, and `savingsRateParity` migration
- [x] Plan 105.10: (Wave 3) `PATCH /api/loans/:id` and `/api/reports/paid-off-loans` endpoints plus `paidOffLoansReportService`, `koperasiService`, and `LoanDetailModal` migration
- [x] Plan 105.11: (Wave 4) `/api/cash-flow/audit` endpoint and `cashFlowAuditService` migration with paired test suite
- [x] Plan 105.12: (Wave 4) `/api/reports/withdrawals` and `/api/reports/shopping-savings-ledger` endpoints plus `withdrawalReportService`, `shoppingSavingsLedgerService`, and `BukuBesarBelanja` migration
- [x] Plan 105.13: (Wave 4) `/api/pos/settings` endpoint, `posSettingsService`/`BayarBonModal`/`StoreCreditScheduleModal` migration, and legacy Supabase banner/helper cleanup
- [x] Plan 105.14: (Wave 4) `/api/suppliers` and `/api/purchase-returns/*` endpoints plus `purchaseReturnService`, `InputReturPembelian`, and `ManajemenReturPembelian` migration
- [x] Plan 105.15: (Wave 4) `/api/products/mutations` and `/api/stock-opname/*` endpoints plus `inventoryMutationService`, `stockOpnameService`, and `StockOpnameAudit` migration
- [x] Plan 105.16: (Wave 5) Remove stale `supabaseClient` mocks in 8 auth, UI, POS, and retail test files
- [x] Plan 105.17: (Wave 5) Remove stale `supabaseClient` mocks in 8 procurement, loan, store-credit, and settlement test files
- [x] Plan 105.18: (Wave 5) Remove stale `supabaseClient` mocks in 8 audit, cash-flow, closing, salary, and user test files
- [x] Plan 105.19: (Wave 5) Scrub legacy Supabase/PostgREST comments across 6 remaining `src/` and `functions/` files
- [x] Plan 105.20: (Wave 6) Delete `supabaseClient`/`supabasePagination`/scratch scripts, uninstall `@supabase/supabase-js`, clean `.env.example`/`.gitignore`, apply/verify D1 local & remote migrations, and verify full typecheck/vitest/build

---

### Phase 106: Aktifkan Kembali Tombol Impor Saldo Simpanan, Atur Tarif Lebaran, dan Impor Saldo Pinjaman saat Diakses Online
**Status:** ✅ Complete
**Objective:** Menghapus pembatasan `isLocalhost` (`disabled={!isLocalhost}`) pada tiga tombol aksi massal di `src/pages/admin/ManajemenAnggota.tsx` (**Impor Saldo Simpanan**, **Atur Tarif Lebaran**, **Impor Saldo Pinjaman**) agar aktif penuh saat diakses secara online (`*.pages.dev` maupun domain produksi), beserta test regresi dan verifikasi `npm run build`.
**Depends on:** Phase 105

**Plans:**
- [x] Plan 106.1: (Wave 1) Hapus pembatasan `isLocalhost` pada ketiga tombol di `ManajemenAnggota.tsx`, tambah unit test hostname online, dan verifikasi `npm run build`

---

### Phase 109: Sempurnakan Import Riwayat Penjualan (Analisa Selisih + Export Excel Bertanda, Auto-SKU Deterministik, & Anti-Dobel Nomor Nota) serta Bakukan Pola Marked Excel Re-Export ke Skill `cloudflare-d1-bulk-import`
**Status:** ✅ Complete
**Objective:** Menyempurnakan alur Import Riwayat Penjualan (.xlsx) pada `/admin/laporan-retail` (analisa selisih baris + ekspor ulang Excel bertanda 2-sheet 100% client-side, opsi Auto-SKU deterministik seragam dengan `/admin/produk`, dan deteksi/proteksi anti-dobel nomor nota di frontend & backend) serta membakukan standar Pre-Import Mismatch Detection & Marked Excel Re-Export ke skill `cloudflare-d1-bulk-import`, `PROJECT_RULES.md`, dan seluruh modal import eksisting lainnya (Produk, Anggota, Simpanan, Pinjaman).
**Depends on:** Phase 108

**Plans:**
- [x] Plan 109.1: (Wave 1) Shared Deterministic Auto-SKU Utility & Generic Marked Excel Analysis Exporter (0 D1 Query)
- [x] Plan 109.2: (Wave 2) Cloudflare D1 Backend Endpoints for Historical Sales Duplicate Check & Idempotent Batch Import
- [x] Plan 109.3: (Wave 2) Sales History Parser Upgrade, Chunked Batch Service & Modal UI (`/admin/laporan-retail`)
- [x] Plan 109.4: (Wave 3) Standardize Marked Excel Re-Export in `cloudflare-d1-bulk-import` Skill & Roll Out to Products, Savings Matrix, Salary & BatchUpdater
- [x] Plan 109.5: (Wave 4) Roll Out Marked Excel Re-Export to Members, Initial Savings & Initial Loans (`/admin/anggota`) + Final Phase 109 Verification

---

### Phase 110: Ganti Filter Cepat "Bulan Ini" di `/admin/laporan-keuangan` dengan Pilihan Bulan Tahun Fiskal Berbasis Tabel Agregat Bulanan (`fiscal_monthly_summaries`) + Cascade Recalculate
**Status:** ✅ Complete
**Objective:** Menyempurnakan halaman Laporan Keuangan Terpadu (`/admin/laporan-keuangan`) dan backend `functions/api/reports/financial.ts` agar sangat hemat kuota baca Cloudflare D1 dengan mengganti tombol cepat "Bulan Ini" menjadi dropdown pilihan bulan tahun fiskal berjalan (Januari s/d Bulan Saat Ini) yang membaca Saldo Awal Bulan `M` langsung dari Saldo Akhir Bulan `M - 1` pada tabel agregat bulanan `fiscal_monthly_summaries` dengan mekanisme dirty-flag (`needs_recalc`) dan cascading recalculate (`K -> currentMonth`).
**Depends on:** Phase 109

**Plans:**
- [x] Plan 110.1: (Wave 1) Create `0012_fiscal_monthly_summaries.sql` (local D1) + Cascade Recalculate Engine (`fiscalMonthlySummary.ts`) & Unit Tests
- [x] Plan 110.2: (Wave 2) Integrate Monthly Summary Fast-Path in `GET /api/reports/financial` + Admin `POST /api/reports/financial/recalculate` & Tests
- [x] Plan 110.3: (Wave 2) Wire Dirty-Flag into POS/Retail, Cash Flow CRUD/Audit, Store Credit & Failed Debits (8 files)
- [x] Plan 110.4: (Wave 2) Wire Dirty-Flag into Deposits, Lebaran Cycles, Shopping Ledger, Member Migration & Orphan Sync (7 files)
- [x] Plan 110.5: (Wave 2) Wire Dirty-Flag into Loan Edits, Approvals, Repayments, Reverts, Imports & Settlements (6 files)
- [x] Plan 110.6: (Wave 2) Wire Dirty-Flag into Purchases/Stock Movements, Purchase Returns, Opname, Closings, POS Reset & System Reset (9 files)
- [x] Plan 110.7: (Wave 3) Replace "Bulan Ini" with Fiscal-Year Month Dropdown, Dynamic Year Preset, Vault Opening Balance Source UI & Full Verification

---

### Phase 111: Terapkan Mekanisme `sync_versions` (Dirty Flag) + Cache Lokal Browser (`IndexedDB`) pada `/admin/anggota` dan `/admin/master-simpan-pinjam`
**Status:** ✅ Complete
**Objective:** Menerapkan pola Version-Based Cache Sync (`sync_versions` / Dirty Flag) antara Cloudflare D1 dan Cache Lokal Browser (`IndexedDB` dengan fallback aman) khusus untuk 3 tabel master (`anggota`, `deposit_types`, dan `loan_types`), menekan Rows Read D1 saat refresh halaman dari ratusan/ribuan baris menjadi hanya 1–3 row reads, lengkap dengan indikator status sinkronisasi, tombol Sinkronkan Ulang, serta pembersihan PII otomatis saat Logout.
**Depends on:** Phase 110

**Plans:**
- [x] Plan 111.1: (Wave 1) Create `0014_create_sync_versions.sql` (local D1), `functions/lib/syncVersion.ts`, and read-only `GET /api/sync/versions` endpoint with unit tests
- [x] Plan 111.2: (Wave 2) Wire conditional single-bump `'anggota'` dirty-flag hooks into members, batch, settlements, repayments, and system reset endpoints + tests
- [x] Plan 111.3: (Wave 2) Wire conditional dirty-flag hooks into `deposit_types`, `loan_types`, bulk imports, and `members/migrate.ts` + update/add backend tests
- [x] Plan 111.4: (Wave 2) Build native IndexedDB + fallback `src/utils/masterSyncCache.ts` engine and hook `clearAllMasterSyncCache()` into all `src/contexts/AuthContext.tsx` logout/session paths + tests
- [x] Plan 111.5: (Wave 3) Integrate `'anggota'` sync cache and mutation invalidations across `memberService`, `memberExcelService`, `settlementService`, `systemResetService`, and `salaryImportService` + tests
- [x] Plan 111.6: (Wave 3) Integrate raw `'deposit_types'`, `'loan_types'`, and satker sync cache + mutation invalidations across `depositManagementService`, `savingsRateService`, `loanService`, and `koperasiService` + tests
- [x] Plan 111.7: (Wave 4) Integrate sync status badges, manual Sinkronkan Ulang buttons, combined version prefetch, and post-write `forceRefresh` on `/admin/anggota` & `/admin/master-simpan-pinjam` + full verification

---

### Phase 112: Gunakan Cache `anggota` Terpadu (`masterSyncCache.ts` + `sync_versions`) untuk Pencarian Anggota di 4 Loket Transaksi (`/admin/kasir`, `/admin/setoran`, `/admin/penarikan-simpanan`, `/admin/pengajuan-pinjaman`)
**Status:** ✅ Complete
**Objective:** Menghubungkan seluruh komponen pencarian/pemilih anggota pada 4 halaman loket transaksi — Kasir POS (`/admin/kasir`), Terima Setoran (`/admin/setoran`), Penarikan Simpanan (`/admin/penarikan-simpanan`), dan Pengajuan Pinjaman (`/admin/pengajuan-pinjaman`) — ke sumber cache tunggal `'anggota'` di `src/utils/masterSyncCache.ts` (dengan 15s in-memory version-check cooldown) melalui helper terpusat `getSyncedMembers` & `getSyncedActiveMembers`, sementara saldo simpanan, sisa limit kredit/bon toko, dan pinjaman aktif sejenis per anggota terpilih tetap diambil secara real-time dari D1.
**Depends on:** Phase 111

**Plans:**
- [x] Plan 112.1: (Wave 1) Add 15s version-check cooldown, centralized `getSyncedMembers`/`getSyncedActiveMembers` helpers, and search helper compatibility with tests
- [x] Plan 112.2: (Wave 2) Connect Kasir POS (`/admin/kasir`) to `getSyncedActiveMembers`, `filterAndRankMembers`, and `RefreshCw` button while keeping `getMemberFinancials` live
- [x] Plan 112.3: (Wave 2) Connect Terima Setoran (`/admin/setoran`) and Penarikan Simpanan (`/admin/penarikan-simpanan`) to `getSyncedActiveMembers` with `RefreshCw` manual refresh buttons and live D1 queries
- [x] Plan 112.4: (Wave 3) Connect Pengajuan Pinjaman (`/admin/pengajuan-pinjaman`) to `getSyncedActiveMembers` and synced `loan_types` cache + full Vitest, build, and Functions typecheck verification

---

### Phase 113: Hubungkan Katalog Produk Kasir POS (`products`) ke `sync_versions` (Dirty Flag) & Cache Lokal `masterSyncCache.ts`
**Status:** ✅ Complete
**Objective:** Menambahkan `'products'` pada tabel `sync_versions` D1 dan memigrasikan cache katalog produk Kasir POS (`siskop_pos_catalog_cache_v1`) ke engine terpadu `src/utils/masterSyncCache.ts` (`IndexedDB`) dengan helper `patchCachedMasterData`, hook dirty-flag pada seluruh mutasi produk/stok masuk/kategori (tanpa membebani `POST /api/pos/checkout`), serta sinkronisasi otomatis non-destruktif saat mount, tab focus, dan interval 120 detik di `/admin/kasir`.
**Depends on:** Phase 112

**Plans:**
- [x] Plan 113.1: (Wave 1) Seed `'products'` `sync_versions` migration `0015`, whitelist `'products'` in `syncVersion` & `/api/sync/versions` tests, and wire `products`/`categories` mutation bumps (`+ sync_version` on single-create)
- [x] Plan 113.2: (Wave 2) Wire conditional `'products'` sync bumps into `stock-movements`, `pos/settings` cleanup, `purchase-returns`, `stock-opname`, and `retail/import-sales` (excluding `checkout` & `parked-notes`) + backend tests
- [x] Plan 113.3: (Wave 1) Extend `masterSyncCache.ts` for `'products'`, implement `patchCachedMasterData`, and clean up legacy `siskop_pos_catalog_cache_v1` on init/invalidate/clearAll + unit tests
- [x] Plan 113.4: (Wave 2) Add `getSyncedProducts` & `getSyncedPosCatalog` in `productService.ts` and replace legacy `siskop_pos_catalog_cache_v1` removals in `ManajemenProduk`, `ManajemenKategori`, and `retail-report.service` + tests
- [x] Plan 113.5: (Wave 2) Wire `invalidateMasterCache('products')` into `koperasiService`, `categoryExcelService`, `purchaseInvoiceService`, `purchaseReturnService`, `stockOpnameService`, and `posSettingsService` + tests
- [x] Plan 113.6: (Wave 3) Wire `/admin/kasir` (`POSPage`, `QuickAddProductModal`, `ProductSearchInput`) to combined `anggota`+`products` mount prefetch, `patchCachedMasterData`, and non-destructive background auto-sync + full verification

### Phase 114: Integrasikan `savings_rate_tiers` ke `sync_versions` (`masterSyncCache.ts`), Perbaiki Fallback Error `addRateTier`, dan Aktifkan Tombol Edit Tier di `/admin/pengaturan`
**Status:** ✅ Complete
**Objective:** Mendaftarkan `'savings_rate_tiers'` ke `sync_versions` (migrasi `0016`, whitelist `SyncMasterTable`, bump atomik via `DB.batch` pada POST/PUT/PATCH/DELETE tier di `functions/api/deposits/rates.ts`), memindahkan cache tier dari `localStorage` (`simkop_savings_rate_tiers`) ke `loadSyncedMasterData` (`IndexedDB`) dengan satu entri cache bersama untuk semua jenis simpanan, menghapus *silent fallback* pada `addRateTier()` (termasuk pemotongan tier lama), dan menambahkan aksi Edit tier di `/admin/pengaturan` yang memanggil `updateRateTier()`.
**Depends on:** Phase 113

**Plans:**
- [x] Plan 114.1: (Wave 1) Migration `0016` seed `'savings_rate_tiers'`, whitelist in `syncVersion.ts`, and atomic `bumpSyncVersionStmt` in `rates.ts` tier mutations + backend tests
- [x] Plan 114.2: (Wave 1) Extend `masterSyncCache.ts` for `'savings_rate_tiers'` + legacy key cleanup, migrate `getRateTiers()` to `loadSyncedMasterData`, remove `addRateTier` silent fallbacks, invalidate after mutations + unit tests
- [x] Plan 114.3: (Wave 2) Add Edit tier modal in `PengaturanKoperasi.tsx` wired to `updateRateTier()` + component test + full build verification

---

## Wave Execution Plan

| Wave | Phases | Rationale |
|------|--------|-----------|
| 1 | Phase 1 | Foundation — harus selesai sebelum semua |
| 2 | Phase 2 | Auth diperlukan oleh semua modul fungsional |
| 3 | Phase 3 + Phase 4 | POS dan Pinjaman independen, dapat paralel |
| 4 | Phase 5 | Inventori bergantung pada katalog produk dari POS; Dashboard butuh semua data |
| 5 | Phase 6 | CRUD Anggota dapat ditambahkan setelah manajemen user |
| 6 | Phase 13 | Refactoring Kasir, dapat berjalan mandiri |
| 7 | Phase 14 | Export/Import Kategori Produk |
| 8 | Phase 15 | Export/Import Katalog Produk |
| 9 | Phase 16 | Dashboard Laporan Keuangan Terpadu (Arus Kas + Estimasi SHU) |
| 10 | Phase 17 | Dashboard Laporan Retail & Inventori POS |
| 11 | Phase 19 | POS Receipt PDF Generator Engine & Modal Integration |
| 12 | Phase 20 | Koperasi Profile Management & Dynamic Receipt Header Configuration |
| 13 | Phase 21 | Resolusi Error Schema Cache koperasi_profile & Migrasi Tabel Profil Koperasi |
| 14 | Phase 22 | Tahan Transaksi POS (F8), Auto-Expire Restock & Pengaturan Kasir |
| 15 | Phase 23 | Relokasi Menu Laporan Retail & Stok ke Kelompok Toko Retail & Inventori |
| 16 | Phase 24 | Shift Buka & Tutup Kasir dengan Rekonsiliasi Kas Kecil POS |
| 17 | Phase 25 | Batasi Metode Pembayaran Khusus Tunai untuk Non-Anggota di POS Kasir |
| 18 | Phase 26 | Konfigurasi Dinamis Persentase Diskon Anggota di Pengaturan Kasir POS |
| 19 | Phase 27 | Perbaiki Fitur Cetak PDF Laporan Retail & Inventori Toko |
| 20 | Phase 28 | Identitas Anggota Aktif pada Modal Pembayaran Kasir (F9) |
| 21 | Phase 29 | Refactor Template & Parser Import Produk Tanpa Kolom Kategori |
| 22 | Phase 30 | Edit Faktur Pembelian dengan Audit Log & Rekonsiliasi Stok |
| 23 | Phase 31 | Searchable Autocomplete Combobox Produk pada Modal Tambah Barang Masuk |
| 24 | Phase 32 | Implementasi Modul Retur Pembelian ke Supplier dengan Otomatisasi Restock Klaim Selesai |
| 25 | Phase 33 | Pindahkan Kelompok Menu Toko Retail & Inventori ke Atas Simpan Pinjam |
| 26 | Phase 34 | Implementasi Laporan Mutasi Barang Gudang Sesuai Skema Database SIMKOP |
| 27 | Phase 35 | Penyelarasan Tombol Export Excel & Cetak PDF Laporan Mutasi Barang |
| 28 | Phase 36 | Searchable Autocomplete Produk pada Mode Kartu Stok Laporan Mutasi |
| 29 | Phase 37 | Implementasi Kontrol Pagination pada Tabel Retur Pembelian |
| 30 | Phase 38 | Konfigurasi Ukuran Kertas Thermal Struk (58mm vs 80mm) |
| 31 | Phase 44 | Implementasi Impor Pinjaman Migrasi, Jadwal Angsuran & Rekonsiliasi Sisa Hutang |
| 32 | Phase 45 | Implementasi Ekspor Excel & PDF 14 Kolom Komprehensif pada Manajemen Anggota |
| 33 | Phase 46 | Implementasi Opsi Tahun Dinamis Berdasarkan Tahun Pinjaman Belum Lunas Terlama pada Matriks Pinjaman |
| 34 | Phase 47 | Filter Tahun Dinamis Matriks Kepatuhan Simpanan Menggantung |
| 35 | Phase 48 | Revisi Form Modal Tambah Anggota Baru pada Manajemen Anggota |
| 36 | Phase 49 | Clean Slate Verification & Reset Data Anggota |
| 37 | Phase 50 | Pengaturan Tarif Berjenjang & Buku Besar Matriks Simpanan |
| 38 | Phase 51 | Bulk Auto-Reconcile Matriks Simpanan |
| 39 | Phase 52 | Refactor Tampilan Sel Matriks Kepatuhan Simpanan 3 Sub-Baris |
| 40 | Phase 53 | Ekspor & Impor Matriks Simpanan via Excel (.xlsx) |
| 41 | Phase 54 | Saldo Kas Riil Anggota pada Matriks Simpanan |
| 42 | Phase 55 | Rapikan Layout Kas Riil Anggota pada Matriks Simpanan |
| 43 | Phase 56 | Ubah Urutan Grid Matriks Buku Besar Simpanan Menjadi Bulan Terbaru (Descending) |
| 44 | Phase 57 | Auto-Scroll Horisontal ke Bulan Ini pada Modal Matriks Simpanan |
| 45 | Phase 58 | Jejak Audit & Dokumentasi Bukti Pembayaran Matriks Simpanan |
| 46 | Phase 59 | Integrasi Pembayaran Kasir POS Menggunakan Simpanan Belanja |
| 47 | Phase 60 | Tampilan Angka Nominal Angsuran Berwarna Dinamis di Matriks Pinjaman |
| 48 | Phase 63 | Otomatisasi Input Nominal Pelunasan Kekurangan Angsuran pada Modal Dokumentasi Bukti Pelunasan |
| 49 | Phase 64 | Relokasi Toolbar Tombol Aksi Matriks Pinjaman ke Baris Filter dan Pencarian |
| 50 | Phase 65 | Tabel Data Gaji & Rekening dengan Autocompletion dan Pagination di /admin/import-gaji |

---

## Progress Summary

| Phase | Name | Status | Plans | Complete |
|-------|------|--------|-------|----------|
| 1 | Foundation & Design System | ✅ | 3/3 | 100% |
| 2 | Autentikasi & User Management | ✅ | 4/4 | 100% |
| 3 | Kasir (POS) & Parked Notes | ✅ | 5/5 | 100% |
| 4 | Pinjaman (0% Bunga) & Simpanan | ✅ | 5/5 | 100% |
| 5 | Inventori, Restock & Dashboard | ✅ | 5/5 | 100% |
| 6 | Manajemen Anggota Koperasi | ✅ | 3/3 | 100% |
| 7 | Backup Database | ✅ | 2/2 | 100% |
| 8 | Konfigurasi & Fleksibilitas Simpan Pinjam Dinamis | ✅ | 5/5 | 100% |
| 9 | Modul Pinjaman Komprehensif (THP & FIFO) | ✅ | 7/7 | 100% |
| 10 | Export Template and Salary-Account Reconciliation Import | ✅ | 4/4 | 100% |
| 11 | Buku Pembantu & Kliring Penyelesaian Hak-Kewajiban Anggota Keluar | ✅ | 3/3 | 100% |
| 12 | Member Resignation Settlement Actions | ✅ | 3/3 | 100% |
| 13 | Refactoring Modul Kasir (POS) SIMKOP Enterprise | ✅ | 5/5 | 100% |
| 14 | Product Categories Excel Template Export and Batch Import | ✅ | 2/2 | 100% |
| 15 | Product Catalog Excel Template Export and Batch Import | ✅ | 2/2 | 100% |
| 16 | Dashboard Laporan Keuangan Terpadu | ✅ | 3/3 | 100% |
| 17 | Dashboard Laporan Retail & Inventori POS | ✅ | 3/3 | 100% |
| 18 | Refactor Native Browser Dialogs | ✅ | 3/3 | 100% |
| 19 | Download PDF Struk Transaksi POS | ✅ | 1/1 | 100% |
| 20 | Manajemen Profil Koperasi & Header Struk POS | ✅ | 1/1 | 100% |
| 21 | Resolusi Error Schema Cache koperasi_profile & Migrasi Tabel Profil Koperasi | ✅ | 1/1 | 100% |
| 22 | Tahan Transaksi POS (F8), Auto-Expire Restock & Pengaturan Kasir | ✅ | 4/4 | 100% |
| 23 | Relokasi Menu Laporan Retail & Stok ke Kelompok Toko Retail & Inventori | ✅ | 2/2 | 100% |
| 24 | Shift Buka & Tutup Kasir dengan Rekonsiliasi Kas Kecil POS | ✅ | 3/3 | 100% |
| 25 | Batasi Pembayaran Non-Anggota di POS Kasir | ✅ | 3/3 | 100% |
| 26 | Konfigurasi Dinamis Persentase Diskon Anggota di POS | ✅ | 5/5 | 100% |
| 27 | Perbaiki Fitur Cetak PDF Laporan Retail & Inventori Toko | ✅ | 3/3 | 100% |
| 28 | Identitas Anggota Aktif pada Modal Pembayaran Kasir (F9) | ✅ | 2/2 | 100% |
| 29 | Refactor Template & Import Produk Tanpa Kategori | ✅ | 3/3 | 100% |
| 30 | Edit Faktur Pembelian, Audit Log & Stok | ✅ | 4/4 | 100% |
| 31 | Searchable Autocomplete Combobox Produk pada Modal Tambah Barang Masuk | ✅ | 3/3 | 100% |
| 32 | Retur Pembelian ke Supplier & Restock Klaim | ✅ | 4/4 | 100% |
| 33 | Pindahkan Kelompok Menu Toko Retail & Inventori ke Atas Simpan Pinjam | ✅ | 2/2 | 100% |
| 34 | Laporan Mutasi Barang Gudang | ✅ | 5/5 | 100% |
| 35 | Penyelarasan Tombol Header Laporan Mutasi | ✅ | 2/2 | 100% |
| 36 | Autocomplete Mode Kartu Stok Laporan Mutasi | ✅ | 2/2 | 100% |
| 37 | Kontrol Pagination Tabel Retur Pembelian | ✅ | 2/2 | 100% |
| 38 | Ukuran Kertas Thermal Struk (58mm/80mm) | ✅ | 3/3 | 100% |
| 39 | Unggah Logo Koperasi ke Cloudinary & Render Dinamis di Login | ✅ | 3/3 | 100% |
| 40 | Data Migrasi Anggota Murni As-Is Tanpa Rumus | ✅ | 3/3 | 100% |
| 41 | Refactor Aksi Anggota: Hapus Delete & Detail Migrasi | ✅ | 3/3 | 100% |
| 42 | Impor Anggota: Saldo As-Is & Timpa Mutlak (Exact Replacement) | ✅ | 3/3 | 100% |
| 43 | Penggantian Baki Penuh (Exact Overwrite) Tanpa Akumulasi | ✅ | 3/3 | 100% |
| 44 | Impor Pinjaman Migrasi, Jadwal & Rekonsiliasi Hutang | ✅ | 3/3 | 100% |
| 45 | Ekspor Excel & PDF 14 Kolom Komprehensif Anggota | ✅ | 4/4 | 100% |
| 46 | Opsi Tahun Dinamis Matriks Pinjaman | ✅ | 3/3 | 100% |
| 47 | Filter Tahun Dinamis Matriks Kepatuhan Simpanan Menggantung | ✅ | 3/3 | 100% |
| 48 | Revisi Form Modal Tambah Anggota Baru pada Manajemen Anggota | ✅ | 2/2 | 100% |
| 49 | Clean Slate Verification & Reset Data Anggota | ✅ | 2/2 | 100% |
| 50 | Pengaturan Tarif Berjenjang & Buku Besar Matriks Simpanan | ✅ | 4/4 | 100% |
| 51 | Bulk Auto-Reconcile Matriks Simpanan | ✅ | 3/3 | 100% |
| 52 | Refactor Tampilan Sel Matriks Kepatuhan Simpanan 3 Sub-Baris | ✅ | 3/3 | 100% |
| 53 | Ekspor & Impor Matriks Simpanan via Excel (.xlsx) | ✅ | 4/4 | 100% |
| 54 | Saldo Kas Riil Anggota pada Matriks Simpanan | ✅ | 3/3 | 100% |
| 55 | Rapikan Layout Kas Riil Anggota Matriks | ✅ | 2/2 | 100% |
| 56 | Grid Matriks Simpanan Descending Terbaru | ✅ | 2/2 | 100% |
| 57 | Auto-Scroll ke Bulan Ini Modal Matriks Simpanan | ✅ | 2/2 | 100% |
| 58 | Jejak Audit & Dokumentasi Bukti Simpanan | ✅ | 3/3 | 100% |
| 59 | Integrasi Pembayaran Simpanan Belanja di POS | ✅ | 3/3 | 100% |
| 60 | Angka Nominal Angsuran Berwarna Dinamis di Matriks Pinjaman | ✅ | 3/3 | 100% |
| 61 | Transformasi Modal Buku Bantu Angsuran Pinjaman Menjadi Matriks Interaktif (UX Simpanan) | ✅ | 3/3 | 100% |
| 62 | Tampilkan Total Kumulatif Terbayar s/d Bulan Tertentu pada Hover Tooltip Matriks Pinjaman | ✅ | 3/3 | 100% |
| 63 | Otomatisasi Input Nominal Pelunasan Kekurangan Angsuran pada Modal Dokumentasi Bukti Pelunasan | ✅ | 2/2 | 100% |
| 64 | Relokasi Toolbar Tombol Aksi Matriks Pinjaman ke Baris Filter dan Pencarian | ✅ | 2/2 | 100% |
| 65 | Tabel Data Gaji & Rekening dengan Autocompletion & Pagination | ✅ | 2/2 | 100% |
| 66 | Tampilkan Nilai Perkiraan Sisa THP dan Defisit Ambang Batas pada Validasi Pengajuan Pinjaman | ✅ | 1/1 | 100% |
| 67 | Tampilkan Riwayat Permohonan Pinjaman yang Sudah Diapprove di /admin/approval | ✅ | 1/1 | 100% |
| 68 | Implementasi Menu Laporan Terintegrasi Pengawasan & Pencairan Simpanan | ✅ | 2/2 | 100% |
| 69 | Pertahankan Posisi Scroll Sidebar Navigasi saat Berpindah Menu Halaman | ✅ | 1/1 | 100% |
| 70 | Sinkronisasi Default Jumlah Master Simpan Pinjam dengan Tarif Bertingkat & Validasi Pinjaman | ✅ | 2/2 | 100% |
| 71 | Tambahkan Simpanan Pokok ke Konfigurasi Tarif Simpanan Bertingkat | ✅ | 2/2 | 100% |
| 72 | Penguraian Mundur Simpanan Wajib Bertingkat dan Validasi Selisih Impor Excel | ✅ | 3/3 | 100% |
| 73 | Implementasi Windowing 12 Bulan Bergulir dengan Saldo Bawaan Akumulatif pada Matriks Tracking Simpanan | ✅ | 3/3 | 100% |
| 74 | Terapkan Jendela 12 Bulan Bergulir Lintas Tahun Berdasarkan Bulan Pembayaran Terakhir Anggota di Matriks Simpanan | ✅ | 3/3 | 100% |
| 75 | Standarisasi Penomoran Otomatis Kwitansi Pelunasan Angsuran (KW-PINJ) Anti-Bentrok | ✅ | 4/4 | 100% |
| 76 | Integrasi Pilihan Jenis Pinjaman dan Pembatasan Tenor Dinamis pada Pengajuan Pinjaman Baru | ✅ | 3/3 | 100% |
| 77 | Dukung Multi-Pinjaman Berjalan per Anggota pada Matriks Pinjaman | ✅ | 3/3 | 100% |
| 78 | Migrasi Transaksi Multi-Tabel POS ke Atomic RPC Supabase | ✅ | 3/3 | 100% |
| 79 | Migrasi Transaksi Simpan Pinjam ke Atomic RPC Supabase (approveLoan & recordRepayment) | ✅ | 3/3 | 100% |
| 80 | Migrasi Restock Faktur Pembelian ke Atomic PostgreSQL RPC (create_purchase_invoice_atomic) | ✅ | 3/3 | 100% |
| 81 | Modularisasi & Pemisahan Monolith koperasiService.ts ke Domain Services Terpisah | ✅ | 3/3 | 100% |
| 82 | Dinamisasi Ambang Batas Minimum Sisa THP Pengajuan Pinjaman via Menu Pengaturan | ✅ | 3/3 | 100% |
| 83 | Input Fleksibel & Modal Konfirmasi THP | ✅ | 3/3 | 100% |
| 84 | Resolusi Identitas Anggota & Label Simpanan Laporan Penarikan | ✅ | 3/3 | 100% |
| 85 | Pencairan Massal Simpanan Lebaran | ✅ | 5/5 | 100% |
| 86 | Dinamisasi Dropdown Filter Jenis Simpanan dari Master Database Supabase pada Laporan Penarikan | ✅ | 3/3 | 100% |
| 87 | Pembakuan Tenor Kelipatan 6 Bulan pada Pengajuan Pinjaman Baru | ✅ | 2/2 | 100% |
| 88 | Tambahkan Baris Simpanan Pokok Bersyarat pada Template dan Parser Update Massal Bulanan | ✅ | 3/3 | 100% |
| 89 | Form Validasi Status Anggota Sebelum Pencairan Simpanan Pokok | ✅ | 3/3 | 100% |
| 90 | Implementasi Tombol Reset Transaksi Keuangan pada Laporan Keuangan Terpadu | ✅ | 3/3 | 100% |
| 91 | Tambahkan Kolom Saldo Awal Terbayar Pra-Tahun pada Matriks Pinjaman | ✅ | 3/3 | 100% |
| 92 | Perbaiki Bug Double Negation pada Perhitungan Net Settlement Kliring Anggota Keluar | ✅ | 2/2 | 100% |
| 93 | Perbaiki Cetak Lembar Settlement Kliring: 1 Halaman Ukuran F4 & Pertahankan Data Anggota Aktif | ✅ | 2/2 | 100% |
| 94 | Sinkronisasi Otomatis Pelunasan Jadwal Angsuran saat Kliring Pengunduran Diri Anggota | ✅ | 3/3 | 100% |
| 96 | Konsolidasi & Simulasi Tenor Angsuran Bon Toko + Buku Bantu Angsuran Bon Toko | ✅ | 4/4 | 100% |
| 97 | Otomatisasi Pencatatan Kwitansi Per Periode, Guard Tanggal/Status Impor Pinjaman & Sinkronisasi Laporan | ✅ | 4/4 | 100% |
| 98 | Tutup Bulan Berjenjang (Roll-Forward & Per-Member Snapshot) serta Lampiran PDF Berita Acara | ✅ | 7/7 | 100% |

---

## Timeline

| Phase | Started | Completed | Duration |
|-------|---------|-----------|----------|
| 1 | — | — | — |
| 2 | — | — | — |
| 3 | — | — | — |
| 4 | — | — | — |
| 5 | — | — | — |
| 6 | — | 2026-09-27 | — |
| 7 | 2026-09-27 | 2026-09-27 | 1 day |
| 8 | 2026-09-27 | 2026-09-27 | 1 day |
| 9 | — | — | — |
| 10 | 2026-09-27 | 2026-09-27 | 1 day |
| 11 | 2026-09-28 | 2026-09-28 | 1 day |
| 12 | 2026-09-28 | 2026-09-28 | 1 day |
| 13 | 2026-09-28 | 2026-09-28 | 1 day |
| 14 | 2026-09-28 | 2026-09-28 | 1 day |
| 15 | 2026-09-28 | 2026-09-30 | — |
| 16 | 2026-09-30 | 2026-09-30 | 1 day |
| 17 | 2026-09-30 | 2026-09-30 | 1 day |
| 18 | 2026-10-28 | 2026-10-28 | 1 day |
| 19 | 2026-10-28 | 2026-10-28 | 1 day |
| 20 | 2026-10-28 | 2026-10-28 | 1 day |
| 21 | 2026-10-28 | 2026-10-28 | 1 day |
| 22 | 2026-10-28 | 2026-10-28 | 1 day |
| 23 | 2026-10-28 | 2026-10-28 | 1 day |
| 24 | 2026-10-28 | 2026-10-28 | 1 day |
| 25 | 2026-10-29 | 2026-10-29 | 1 day |
| 26 | 2026-10-29 | 2026-10-29 | 1 day |
| 27 | 2026-10-29 | 2026-10-29 | 1 day |
| 28 | 2026-10-30 | 2026-10-30 | 1 day |
| 29 | 2026-10-30 | 2026-10-30 | 1 day |
| 30 | 2026-10-30 | 2026-10-30 | 1 day |
| 31 | 2026-10-30 | 2026-10-30 | 1 day |
| 32 | 2026-10-30 | 2026-10-30 | 1 day |
| 33 | 2026-10-30 | 2026-10-30 | 1 day |
| 34 | 2026-10-30 | 2026-10-30 | 1 day |
| 35 | 2026-10-30 | 2026-10-30 | 1 day |
| 36 | 2026-10-30 | 2026-10-30 | 1 day |
| 37 | 2026-10-30 | 2026-10-30 | 1 day |
| 38 | 2026-10-30 | 2026-10-30 | 1 day |
| 39 | 2026-10-30 | 2026-10-30 | 1 day |
| 40 | 2026-10-31 | 2026-10-31 | 1 day |
| 41 | 2026-10-31 | 2026-10-31 | 1 day |
| 42 | 2026-11-01 | 2026-11-01 | 1 day |
| 43 | 2026-11-01 | 2026-11-01 | 1 day |
| 44 | 2026-11-01 | 2026-11-01 | 1 day |
| 45 | 2026-11-01 | 2026-11-01 | 1 day |
| 46 | 2026-11-01 | 2026-11-01 | 1 day |
| 47 | 2026-11-01 | 2026-11-01 | 1 day |
| 48 | 2026-11-01 | 2026-11-01 | 1 day |
| 49 | 2026-11-02 | 2026-11-02 | 1 day |
| 50 | 2026-11-02 | 2026-11-02 | 1 day |
| 51 | 2026-11-02 | 2026-11-02 | 1 day |
| 52 | 2026-11-02 | 2026-11-02 | 1 day |
| 53 | 2026-11-03 | 2026-11-03 | 1 day |
| 54 | 2026-11-03 | 2026-11-03 | 1 day |
| 55 | 2026-11-03 | 2026-11-03 | 1 day |
| 56 | 2026-11-04 | 2026-11-04 | 1 day |
| 57 | 2026-11-04 | 2026-11-04 | 1 day |
| 58 | 2026-11-05 | 2026-11-05 | 1 day |
| 59 | 2026-11-05 | 2026-11-05 | 1 day |
| 60 | 2026-11-08 | 2026-11-08 | 1 day |
| 61 | 2026-11-08 | 2026-11-08 | 1 day |
| 62 | 2026-11-08 | 2026-11-08 | 1 day |
| 63 | 2026-11-08 | 2026-11-08 | 1 day |
| 64 | 2026-11-08 | 2026-11-08 | 1 day |
| 65 | 2026-11-08 | 2026-11-08 | 1 day |
| 66 | 2026-11-08 | 2026-11-08 | 1 day |
| 67 | 2026-11-09 | 2026-11-09 | 1 day |
| 68 | 2026-11-09 | 2026-11-09 | 1 day |
| 69 | 2026-11-09 | 2026-11-09 | 1 day |
| 70 | 2026-11-09 | 2026-11-09 | 1 day |
| 71 | 2026-11-09 | 2026-11-09 | 1 day |
| 72 | 2026-11-09 | 2026-11-09 | 1 day |
| 73 | 2026-11-09 | 2026-11-09 | 1 day |
| 74 | 2026-11-10 | 2026-11-10 | 1 day |
| 75 | 2026-11-10 | 2026-11-10 | 1 day |
| 76 | 2026-11-10 | 2026-11-10 | 1 day |
| 77 | 2026-11-10 | 2026-11-10 | 1 day |
| 78 | 2026-11-11 | 2026-11-11 | 1 day |
| 79 | 2026-11-11 | 2026-11-11 | 1 day |
| 80 | 2026-11-11 | 2026-11-11 | 1 day |
| 81 | 2026-11-11 | 2026-11-11 | 1 day |
| 82 | 2026-11-11 | 2026-11-11 | 1 day |
| 83 | 2026-11-11 | 2026-11-11 | 1 day |
| 84 | 2026-11-11 | 2026-11-11 | 1 day |
| 85 | 2026-11-11 | 2026-11-11 | 1 day |
| 86 | 2026-11-11 | 2026-11-11 | 1 day |
| 87 | 2026-11-11 | 2026-11-11 | 1 day |
| 88 | 2026-11-11 | 2026-11-11 | 1 day |
| 89 | 2026-11-11 | 2026-11-11 | 1 day |
| 90 | 2026-11-11 | 2026-11-11 | 1 day |
| 91 | 2026-11-12 | 2026-11-12 | 1 day |
| 92 | 2026-11-12 | 2026-11-12 | 1 day |
| 93 | 2026-11-12 | 2026-11-12 | 1 day |
| 94 | 2026-11-12 | 2026-11-12 | 1 day |

---

## Arsitektur 3 Mesin "1 Baris + JSON" SISKOP (Master Roadmap 5 Fase)

Spesifikasi lengkap & aturan bisnis terkunci dicatat pada `.gsd/THREE_ENGINE_ROADMAP.md`.

### Phase 115 (3-Engine Fase 1): Fondasi, Skema Aditif D1 (`--local`), Pure Calculation Engines, & Backfill Rekonsiliasi Rp 0
**Status:** ✅ Complete
**Objective:** Membangun fondasi arsitektur 3 Mesin ("1 Baris + JSON") secara aditif (Expand -> Backfill) tanpa mengubah endpoint/UI produksi eksisting: migrasi `0017_three_engine_schema_expand.sql` (`--local`), whitelist `sync_versions` (`active_loans`, `member_deposits`, `flexible_credits`), 3 pure calculation engines (`src/shared/engines/`) + unit test Vitest, serta skrip backfill idempoten dengan gerbang rekonsiliasi selisih **Rp 0**.

### Phase 116 (3-Engine Fase 2): Cutover Mesin 2 — Simpanan (`member_deposits`)
**Status:** ✅ Complete
**Depends on:** Phase 115
**Objective:** Cutover setoran batch + **cancel pembayaran**, pemakaian POS Belanja atomik (0 baris `cash_flow`), Pencairan Massal Lebaran 100% + cancel pencairan, dan cache lokal `member_deposits`.
**Deliverables (Waves 1–7, Plans 116-1 s/d 116-11):**
- Engine 2 + helper D1 (`src/shared/engines/depositSummaryEngine.ts`, `functions/lib/depositEngineD1.ts`), `deposit_types.usage_mode`, zero `audit_logs` & zero `deposit_transactions` writes
- Cutover endpoint `/api/deposits/transactions`, `/api/deposits/batch` (+ `cancel_pembayaran`), `/api/deposits/import`, `/api/deposits/lebaran-payout` (+ `cancel_pencairan` & fix urutan FK insert siklus), dan `/api/pos/checkout` (`paid_deposit` atomik 0 baris `cash_flow`, 0 bump `sync_versions`)
- Cutover service & UI frontend: cache lokal `masterSyncCache` (`member_deposits`), penguncian `KHUSUS_BELANJA_POS` di `/admin/penarikan-simpanan`, `Cancel Pembayaran` & `Cancel Pencairan`, serta update real-time POS Belanja
- 160/160 berkas Vitest (2.218 tests) + 4/4 skenario E2E D1 lokal (`wrangler pages dev dist --local` + `siskop-db --local`) tercatat di `.gsd/phases/116/E2E-REPORT.md` & rekonsiliasi Rp 0

### Phase 117 (3-Engine Fase 3): Cutover Mesin 1 — Pinjaman Berjadwal (`loans`)
**Status:** ✅ Complete
**Depends on:** Phase 116
**Objective:** Hentikan penulisan `loan_schedules`, aktifkan jadwal virtual 1..200, angsuran FIFO batch + **cancel pembayaran**, Top-Up 1 baris rentang, pruning arsip `monthly_summary_json`, dan cache lokal `active_loans`.
**Deliverables (Waves 1–7, Plans 117-1 s/d 117-12):**
- Engine 1 + helper D1 (`src/shared/engines/loanScheduleEngine.ts`, `functions/lib/loanEngineD1.ts`) dengan dirty-check `WHERE`, kas konsolidasi `cash_flow`, 0 baris writes ke `audit_logs`, `loan_schedules`, dan `loan_repayments`
- Cutover endpoint pinjaman (`/api/loans`, `/api/loans/[id]`, `/api/loans/[id]/approve`, `/api/loans/[id]/reject`, `/api/loans/active-same-type`, `/api/loans/matrix`, `/api/loans/repayments`, `/api/loans/import`, `/api/loans/revert-pending`, `/api/loans/prune-summaries`, `/api/loans/products`) serta konsumen sekunder (`pos/checkout`, `store-credit`, `dashboardMetrics`, `reports/paid-off-loans`, `audit-orphan/scan`)
- Cutover service & UI frontend: cache lokal `masterSyncCache` (`active_loans`), sinkronisasi real-time, `Cancel Pembayaran`, dan penghapusan dialog native `alert()`
- 161/161 berkas Vitest (2.250 tests) + 5/5 skenario E2E D1 lokal (`wrangler pages dev dist --local --port 8788` + `siskop-db --local`) tercatat di `.gsd/phases/117/E2E-REPORT.md` & rekonsiliasi Rp 0

### Phase 118 (3-Engine Fase 4): Cutover Mesin 3 — Piutang Bergulir (`flexible_credits`)
**Status:** ✅ Complete
**Depends on:** Phase 117
**Objective:** Penyatuan `BON_TOKO`, `DANA_TALANGAN` (Gagal Debet), `BAYAR_SENDIRI`, akumulasi + manual `due_date` + overdue Admin override, Angsuran ke-n, siklus `PAID`, dan cache lokal `flexible_credits`.
**Deliverables (Waves 1–7, Plans 118-1 s/d 118-16):**
- Engine 3 & helper D1 (`src/shared/engines/flexibleCreditEngine.ts`, `functions/lib/flexibleCreditEngineD1.ts`) dengan dirty-check `WHERE`, kas konsolidasi `cash_flow`, `verifyOverdueAdminOverride` PBKDF2-SHA256 (menggunakan `email`), 0 baris writes ke `audit_logs`, `store_credit_*`, dan `failed_debits*`
- Endpoint Mesin 3 (`/api/flexible-credits`, `/api/flexible-credits/[id]`, `/api/flexible-credits/installments`, `/api/flexible-credits/[id]/installments`) + guard `400 SISA_KLIRING` + guard `409` pada pembatalan siklus `PAID` yang telah memiliki siklus `ACTIVE` baru
- Cutover endpoint `/api/pos/checkout` (`BON_TOKO`, wajib `credit_due_date`, 0 `cash_flow` porsi bon, 0 bump `sync_versions('flexible_credits')`), penolakan `BAYAR_SENDIRI` `400` di `POST /api/loans` (`BSSIPA` tetap Mesin 1 dengan label `"Bayar Sendiri (Berjadwal/Markup)"`), adapter `/api/store-credit/*` & `/api/failed-debits/*`, serta konsumen laporan/audit (`audit-orphan/scan`, `cash-flow/[id]`, `cash-flow/audit`, `reports/financial`, `fiscalMonthlySummary`, `monthly-closing/preview`, `dashboard`, `year-end`, `pos/settings`, `system/reset`, `registers/next`)
- Cutover frontend & cache lokal `masterSyncCache` (`'flexible_credits'`): `flexibleCreditService`, POS (`SplitPaymentModal`, `POSPage`, `MemberCreditBadge`), `BukuBesarBonToko`, `BayarBonModal`, `StoreCreditScheduleModal`, `GagalDebet`, `FailedDebitDetailModal`, `FailedDebitExportImportModal`, `SetoranPage`, `PengajuanPinjaman`, `CashFlowReferenceModal` tanpa dialog native `alert`/`confirm`/`prompt`
- Adaptasi `scripts/backfill-three-engines.mjs` untuk konsistensi internal 4 jenis `flexible_credits`, `162/162` berkas Vitest (`2.279` tests), `6/6` skenario live local D1 E2E (`wrangler pages dev dist --local --port 8788` + `siskop-db --local`) tercatat di `.gsd/phases/118/E2E-REPORT.md` & rekonsiliasi **Rp 0**

### Phase 119 (3-Engine Fase 5): Kliring Atomik, `RESIGNED_DEBT`, SHU Tahun Berjalan, & Archive
**Status:** ✅ Complete
**Depends on:** Phase 118
**Objective:** Perluasan CHECK `RESIGNED_DEBT` pada `anggota.membership_status` & `monthly_member_summaries`, penutupan atomik 3 mesin -> `SISA_KLIRING` + pembekuan hak SHU di `member_settlements`, integrasi Tabel 3B `/admin/tutup-bulan` & RAT, dan arsip tabel lama.
**Deliverables (Waves 1–6, Plans 119-1 s/d 119-14):**
- Migrasi lokal `0018_phase119_clearance_closing_shu.sql` (`--local` ONLY; `0014`–`0018` menunggu persetujuan eksplisit user untuk `--remote`), memperluas CHECK `RESIGNED_DEBT` dan menambah kolom `closing_sisa_kliring` serta `shu_accrued_payable` dengan 0 `DROP TABLE` permanen pada tabel legacy
- Pure Clearance Engine (`src/shared/engines/clearanceEngine.ts`) & atomic closeout (`functions/lib/clearanceEngineD1.ts`, `functions/lib/depositEngineD1.ts`) untuk 4 mode kliring (`SURPLUS`, `IMPAS`, `DEFICIT_PAID`, `DEFICIT_INSTALLMENT` -> `SISA_KLIRING`), pembekuan basis SHU pra-kliring, dan waterfall deterministik (`BON_TOKO -> DANA_TALANGAN -> BAYAR_SENDIRI -> Non-Reguler -> REGULER/GAJISIPA`)
- Cutover backend (`/api/settlements/*`, `/api/flexible-credits/installments` auto-transition `RESIGNED_DEBT <-> RESIGNED`, `audit-orphan/scan`, `dashboardMetrics`, guard `ACTIVE`-only transaksi, `fiscalMonthlySummary`, `reports/financial`, `monthly-closing/*`, `year-end/*` RAT eks-anggota + `KOMPENSASI_SHU` + `ACCRUED_PAYABLE` + `claim_accrued_shu` + loan pruning)
- Cutover frontend & exporters (`/admin/clearance` & `/admin/kliring`, `/admin/tutup-bulan`, `/admin/laporan-keuangan`, `/admin/tutup-buku`, `/admin/anggota`, `/admin/setoran`) dengan 0 `audit_logs` writes dan 0 dialog native browser
- Rekonsiliasi `scripts/backfill-three-engines.mjs` **Rp 0**, `7/7` skenario live local D1 E2E (`wrangler pages dev dist --local --port 8788` + `siskop-db --local`) tercatat di `.gsd/phases/119/E2E-REPORT.md`, `170/170` berkas Vitest (`2.328` tests), `tsc` (frontend & `functions/tsconfig.json`), `npm run build`, dan `validate-all.ps1` lulus 100%

---

### Phase 120: Migrasi `/admin/produk` ke Cache `IndexedDB` Bersama (`masterSyncCache('products')`) + Delta Row Sync (`updated_after`) & In-Place Row Patching
**Status:** ✅ Complete
**Depends on:** Phase 119
**Objective:** Memindahkan halaman Manajemen Produk (`/admin/produk`) dari query langsung D1 (`fetchProductsPage`) ke cache `IndexedDB` bersama (`masterSyncCache.ts` tabel `'products'`) yang berbagi store tunggal dengan `/admin/kasir`, dilengkapi indeks D1 `idx_products_updated_at` (`0019_idx_products_updated_at.sql`, `--local` ONLY), endpoint delta sync `GET /api/products?updated_after=...`, merge baris berbasis `lastSyncedAt`, in-place row patching pasca mutasi produk/stok/checkout POS, serta pewarnaan asal data per baris (`INDEXEDDB_CACHE` Hitam vs `D1_LIVE` Hijau vs `VIRTUAL_COMPUTED` Ungu Gelap).
**Plans:**
- [x] Plan 120.1: (Wave 1) Indeks D1 `0019_idx_products_updated_at.sql` & Dukungan Delta Sync (`?updated_after=`) + Konsistensi `updated_at` pada Backend API Produk & POS
- [x] Plan 120.2: (Wave 2) Engine `lastSyncedAt` Delta Merge, In-Place Row Patching & Per-Row `DataOrigin` Tagging di `masterSyncCache.ts` & `productService.ts` + Unit Tests
- [x] Plan 120.3: (Wave 3) Integrasi Cache Bersama Delta-Synced di `/admin/produk` (`ManajemenProduk.tsx`) & `/admin/kasir` (`src/pages/pos/index.tsx`) + Verifikasi Empiris Penuh
**Verification:**
- `17/17` must-haves PASS (`.gsd/phases/120/VERIFICATION.md`): migrasi `0019_idx_products_updated_at.sql` terpasang di `--local` only, `npx tsc --noEmit`, `npx tsc -p functions/tsconfig.json --noEmit`, `npx vitest run`, `npm run build`, dan `.\scripts\validate-all.ps1` lulus 100%.

---

### Phase 121: Shared `IndexedDB` Cache + Delta Sync & In-Place Row Patching pada Halaman Manajemen Pembelian (`/admin/pembelian`)
**Status:** ✅ Complete
**Depends on:** Phase 120
**Objective:** Mengoptimalkan halaman Manajemen Pembelian (`/admin/pembelian` — `src/pages/admin/ManajemenPembelian.tsx`) agar pencarian produk restock menggunakan cache `IndexedDB` bersama (`masterSyncCache('products')` via `loadSyncedProductsCatalog()`, 0 D1 reads), menerapkan cache `IndexedDB` + incremental delta sync (`updated_after`) pada riwayat pembelian, in-place row patching pada kedua cache (produk & riwayat pembelian) pasca simpan/edit pembelian dengan `updated_products` + `purchase` dari backend dan 0 `audit_logs` writes, serta konsistensi pewarnaan 3 lapisan Opsi B (`DataOriginScope` per baris `tr` + `DataOriginValue` Ungu Gelap untuk nilai terhitung memori, label statis tetap Hitam).
**Plans:**
- [x] Plan 121.1: (Wave 1) Migrasi Lokal `0020_idx_purchases_updated_at.sql` (`--local` only) + Delta Sync `GET ?mode=purchases&updated_after=` + Chunked `purchase_items` Lookup + `POST` `updated_products`/`purchase` Payload
- [x] Plan 121.2: (Wave 2) Engine `'purchases'` Delta Sync & In-Place `patchCachedPurchaseRows` di `masterSyncCache.ts`, Integrasi `purchaseService.ts` & `purchaseInvoiceService.ts` (Dual-Store Patching + Zero-D1 Invoice Checks) + Unit Tests
- [x] Plan 121.3: (Wave 3) Migrasi `ManajemenPembelian.tsx` ke Shared `'products'` & `'purchases'` IndexedDB Delta Cache, Pewarnaan 3 Lapisan Opsi B (`DataOriginScope`/`DataOriginValue`), `ManajemenPembelian.test.tsx`, & Gerbang Verifikasi Empiris Penuh
**Verification:**
- `17/17` must-haves PASS (`.gsd/phases/121/VERIFICATION.md`): migrasi `0020_idx_purchases_updated_at.sql` terpasang di `--local` only, `npx tsc --noEmit`, `npx tsc -p functions/tsconfig.json --noEmit`, `npx vitest run`, `npm run build`, dan `.\scripts\validate-all.ps1` lulus 100%.

---

### Phase 122: Period-Scoped `IndexedDB` Cache + Delta Sync (`created_after`) & Lazy Receipt Cache pada Halaman Laporan Retail (`/admin/laporan-retail`)
**Status:** ✅ Complete
**Depends on:** Phase 121
**Objective:** Mengoptimalkan halaman Laporan Retail (`/admin/laporan-retail` — `src/pages/admin/laporan-retail/` & `src/services/retail-report.service.ts`) agar menggunakan cache `IndexedDB` per periode (`startDate..endDate`) dengan retensi LRU (maks 12 periode), delta sync berindeks (`created_after` untuk `sales`, shift `OPEN`/berubah untuk `pos_shifts`), lazy load + cache permanen per `sale_id` (LRU maks 100 struk) untuk `SaleReceiptModal`, sinkronisasi in-place pasca Checkout POS & invalidasi tertarget pasca Impor Penjualan Historis (.xlsx), shared catalog `loadSyncedProductsCatalog()` untuk valuasi stok (0 D1 reads), serta pewarnaan 3 lapisan Opsi B (`DataOriginScope` per baris `tr`, `DataOriginValue` Ungu Gelap untuk KPI terhitung memori, label/header statis tetap Hitam) dengan 0 `audit_logs` writes dan migrasi indeks `--local` only jika diperlukan.
**Plans:**
- [x] Plan 122.1: (Wave 1) Audit Endpoint Laporan Retail & Implementasi Backend Indexed Delta Sync (`created_after` / `updated_after`) dengan Agregat HPP per Nota (`total_cogs` / `gross_profit`)
- [x] Plan 122.2: (Wave 2) Period-Scoped `IndexedDB` Cache (LRU 12 Periode), Lazy Receipt Cache (LRU 100 Struk), Delta Merge, In-Place POS Patch & Targeted Import Invalidation + Unit Tests
- [x] Plan 122.3: (Wave 3) Integrasi UI `/admin/laporan-retail` & `SaleReceiptModal` dengan Pewarnaan 3 Lapisan Opsi B (`DataOriginScope` / `DataOriginValue`), Kontrol Sinkronisasi & Verifikasi Empiris Penuh
**Verification:**
- `16/16` must-haves PASS (`.gsd/phases/122/VERIFICATION.md`): `npx tsc --noEmit`, `npx tsc -p functions/tsconfig.json --noEmit`, `npx vitest run`, `npm run build`, dan `.\scripts\validate-all.ps1` lulus 100%, 0 `audit_logs` writes, `--local` D1 only.

---

### Phase 123: Lengkapi Optimasi `/admin/tutup-buku` Tahun Berjalan (`RAT-1`): Stamp-Validated `IndexedDB` Preview Cache, Hidrasi 894 Anggota dari Cache Lokal, & Pewarnaan `VIRTUAL_COMPUTED`
**Status:** ✅ Complete
**Depends on:** Phase 122
**Objective:** Menutup celah terakhir pada halaman Tutup Buku / RAT (`/admin/tutup-buku`) untuk tahun fiskal berjalan (`RAT-1`) dengan menambahkan endpoint stempel ringan `?action=preview-stamps&year=YYYY` (≤25 `rows_read`, 0 `audit_logs`) dan mode hemat anggota `?skip_member_profiles=1` (hemat 894 `rows_read` `SCAN anggota`, selisih Rp 0), stamp-validated `IndexedDB` preview cache (`rat_preview:${year}`, LRU maks 3 tahun, cooldown 15 detik, pembersihan saat logout), hidrasi daftar lengkap 894 anggota aktif dari cache bersama `loadSyncedMasterData('anggota')`, tombol Sinkronkan (*force refresh*), serta presisi pewarnaan 3 lapisan Opsi B pada tabel Rincian Pembagian SHU Anggota (identitas mengikuti cache `'anggota'` Hitam, kontribusi mengikuti asal pratinjau Hitam/Hijau, kolom rumus SHU `VIRTUAL_COMPUTED` Ungu Gelap `#6d28d9`, label/header tetap Hitam `#000000`).
**Plans:**
- [x] Plan 123.1: (Wave 1) Endpoint Stempel Ringan (`?action=preview-stamps&year=YYYY`) & Mode Hemat Anggota (`?skip_member_profiles=1`) pada `functions/api/year-end/index.ts` + Unit Tests Backend
- [x] Plan 123.2: (Wave 2) Stamp-Validated `IndexedDB` Cache `RAT-1` (`closingArchiveCache.ts`), Hidrasi Lokal `anggota` (`yearEndClosingService.ts`), Pewarnaan 3 Lapisan Opsi B & Tombol Sinkronkan (`TutupBuku.tsx`) + Full Quality Gate
**Verification:**
- `10/10` must-haves PASS (`.gsd/phases/123/VERIFICATION.md`): `npx tsc --noEmit`, `npx tsc -p functions/tsconfig.json --noEmit`, `npx vitest run`, `npm run build`, dan `.\scripts\validate-all.ps1` lulus 100%, 0 migrasi D1 baru, 0 `audit_logs` writes, paritas Rp 0.

---

### Phase 124: Refactor `/admin/audit-orphan` Menjadi Alat Diagnostik On-Demand "Cek Konsistensi 3 Mesin (Pra-RAT)" (0 Legacy Scans, 0 Auto-Scan, SARGable per Tahun Fiskal)
**Status:** ✅ Complete
**Depends on:** Phase 123
**Objective:** Meringkas dan memodernisasi modul `/admin/audit-orphan` (`functions/api/audit-orphan/*`, `src/services/orphanAuditService.ts`, `src/pages/admin/AuditDataOrphan.tsx`, serta shortcut di `/admin/laporan-keuangan`, `/admin/tutup-buku`, dan navigasi admin) agar 100% selaras dengan Arsitektur 3 Mesin "1 Baris + JSON": menghapus total 6 tabel legacy & `audit_logs`, memfokuskan `GET /api/audit-orphan/scan?year=YYYY` (read-only, `requireAdmin`, `Cache-Control: no-store`, SARGable `transaction_date >= ? AND transaction_date <= ?`) pada 4 kategori pemeriksaan (`engine1_loans`, `engine2_deposits`, `engine3_flexible_credits`, `cash_flow_integrity`), menerapkan 100% on-demand UI (0 auto-scan saat mount) dengan pewarnaan 3 lapisan Opsi B, 0 native `alert()`/`confirm()`, 0 migrasi D1 baru, dan 0 penulisan ke `audit_logs`.
**Plans:**
- [x] Plan 124.1: (Wave 1) Refactor Backend `functions/api/audit-orphan/*` ke Scanner Konsistensi 3 Mesin SARGable (0 Legacy Scans, 0 `audit_logs`) + `EXPLAIN QUERY PLAN` & Backend Vitest Suite
- [x] Plan 124.2: (Wave 2) Upgrade `orphanAuditService.ts`, On-Demand UI `AuditDataOrphan.tsx` ("Cek Konsistensi 3 Mesin (Pra-RAT)"), Pewarnaan Opsi B, Shortcut di `laporan-keuangan` & `TutupBuku`, Frontend Tests, & 5-Gate Verification
**Verification:**
- `10/10` must-haves PASS (`.gsd/phases/124/VERIFICATION.md`): `npx tsc --noEmit`, `npx tsc -p functions/tsconfig.json --noEmit`, `npx vitest run`, `npm run build`, dan `.\scripts\validate-all.ps1` lulus 100%, 0 migrasi D1 baru, 0 referensi tabel legacy/`audit_logs`, 0 auto-scan saat mount.







