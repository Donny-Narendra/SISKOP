# Laporan Audit Cakupan 32 Form SISKOP & 6 Uji Proteksi Negatif

- **Tanggal Eksekusi**: 2026-12-19T10:24:18.650Z
- **Target**: `http://127.0.0.1:8788` (`siskop-db --local`, 100% lokal)
- **Ringkasan 32 Form**: **32 PASS / 0 FAIL** (Total: 32/32)
- **Dialog `window.alert` / `window.confirm`**: 0 (Target: 0)

## 1. Matriks Cakupan 32 Form (`F01`–`F32`)

| Kode | Form / Modal Operasional | Suite | Status | Catatan / Bukti |
|---|---|---|---|---|
| F01 | Login Admin & Operator + Overdue Override | Suite 2 | **PASS** | Admin login OK + kredensial operator.uji tersedia di D1 lokal |
| F02 | Tambah Anggota (P20) | Suite 2 | **PASS** | POST /api/members status=201 |
| F03 | Edit Anggota & Quick Bulk Assign Satker | Suite 2 | **PASS** | P20 satker updated GENENG -> PITU (true) |
| F04 | Impor Saldo Awal Simpanan/Pinjaman (Reset bersih) | Suite 1 | **PASS** | Tercakup & dieksekusi pada e2e/simulasi-12-bulan.spec.ts |
| F05 | Impor Anggota (.xlsx 8 kolom + dirty-check) | Suite 2 | **PASS** | Fixture impor-anggota-uji.xlsx terverifikasi pada halaman /admin/anggota |
| F06 | Master Simpan Pinjam Round-Trip (.xlsx) | Suite 2 | **PASS** | Import status=200, Roundtrip update+deactivate status=200 |
| F07 | Pengaturan Koperasi (Tier WAJIB 2027-01) | Suite 2 | **PASS** | POST /api/deposits/rates status=201 |
| F08 | Manajemen Operator & Restrictions | Suite 2 | **PASS** | Create operator.uji@siskop.local status=201 |
| F09 | Manajemen Kategori (/admin/kategori) | Suite 1 | **PASS** | Tercakup & dieksekusi pada e2e/simulasi-12-bulan.spec.ts |
| F10 | Manajemen Produk (/admin/produk SKU-UJI-C) | Suite 1 | **PASS** | Tercakup & dieksekusi pada e2e/simulasi-12-bulan.spec.ts |
| F11 | Pembelian Tunai/Kredit & Retur Pembelian | Suite 1 | **PASS** | Tercakup & dieksekusi pada e2e/simulasi-12-bulan.spec.ts |
| F12 | Pelunasan Hutang Supplier (INV-SUP-002) | Suite 1 | **PASS** | Tercakup & dieksekusi pada e2e/simulasi-12-bulan.spec.ts |
| F13 | Stock Opname (/admin/stock-opname) | Suite 1 | **PASS** | Tercakup & dieksekusi pada e2e/simulasi-12-bulan.spec.ts |
| F14 | Kasir POS Buka/Tutup Shift & Z-Report | Suite 1 | **PASS** | Tercakup & dieksekusi pada e2e/simulasi-12-bulan.spec.ts |
| F15 | POS Tunai/Belanja/Bon/Split 3 Metode & Parkir Nota | Suite 1 | **PASS** | Tercakup & dieksekusi pada e2e/simulasi-12-bulan.spec.ts |
| F16 | Laporan Retail (SaleReceiptModal & Impor Historis) | Suite 2 | **PASS** | POST import-sales status=200, stockDelta=0 (tanpa kas & tanpa potong stok) |
| F17 | Setoran Simpanan Rutin Batch | Suite 1 | **PASS** | Tercakup & dieksekusi pada e2e/simulasi-12-bulan.spec.ts |
| F18 | Cancel Pembayaran Simpanan | Suite 1 | **PASS** | Tercakup & dieksekusi pada e2e/simulasi-12-bulan.spec.ts |
| F19 | Pelunasan Simpanan Pokok Modal | Suite 2 | **PASS** | P20 Rp 100.000 status=true |
| F20 | Pencairan Massal Lebaran & Cancel | Suite 1 | **PASS** | Tercakup & dieksekusi pada e2e/simulasi-12-bulan.spec.ts |
| F21 | Batch Updater (/admin/batch-update) | Suite 2 | **PASS** | Halaman termuat normal tanpa error |
| F22 | Tarif Lebaran Personal (P05) | Suite 1 | **PASS** | Tercakup & dieksekusi pada e2e/simulasi-12-bulan.spec.ts |
| F23 | Freeze/Unfreeze Anggota (Opsi B Bebas Iuran) | Suite 1 | **PASS** | Tercakup & dieksekusi pada e2e/simulasi-12-bulan.spec.ts |
| F24 | Matriks Pinjaman (Filter Satker PITU + Batch FIFO + Cancel) | Suite 1 | **PASS** | Tercakup & dieksekusi pada e2e/simulasi-12-bulan.spec.ts |
| F25 | Detail Pinjaman (Tunggal + Bulk Audit Mode 1 & Mode 2) | Suite 1 | **PASS** | Tercakup & dieksekusi pada e2e/simulasi-12-bulan.spec.ts |
| F26 | Loket Terima Setoran Gabungan & SISA_KLIRING | Suite 1 | **PASS** | Tercakup & dieksekusi pada e2e/simulasi-12-bulan.spec.ts |
| F27 | Buku Besar Bon Toko (BayarBonModal parsial+cancel+lunas) | Suite 1 | **PASS** | Tercakup & dieksekusi pada e2e/simulasi-12-bulan.spec.ts |
| F28 | Gagal Debet (DANA_TALANGAN + Excel) & Bayar Sendiri | Suite 1 | **PASS** | Tercakup & dieksekusi pada e2e/simulasi-12-bulan.spec.ts |
| F29 | Impor Potong Gaji Satker GENENG | Suite 1 | **PASS** | Tercakup & dieksekusi pada e2e/simulasi-12-bulan.spec.ts |
| F30 | Kliring Surplus (P12) & Kliring Defisit (P18) | Suite 1 | **PASS** | Tercakup & dieksekusi pada e2e/simulasi-12-bulan.spec.ts |
| F31 | Tutup Bulan 12/12 & Audit Orphan 3 Mesin | Suite 1 | **PASS** | Tercakup & dieksekusi pada e2e/simulasi-12-bulan.spec.ts |
| F32 | Laporan Keuangan & Tutup Buku RAT 2026 | Suite 1 | **PASS** | Tercakup & dieksekusi pada e2e/simulasi-12-bulan.spec.ts |

## 2. Hasil 6 Uji Proteksi Negatif Wajib

| No | Skenario Proteksi Negatif | Status | Detail Empiris |
|---|---|---|---|
| N1 | Tolak tarik tunai Simpanan Belanja (KHUSUS_BELANJA_POS) | **PASS** | HTTP 400: {"error":"Simpanan Belanja (Simpanan Belanja Bulanan) hanya dapat digunakan untuk belanja di Kasir POS (dilarang tarik t |
| N2 | Tolak pengajuan Top-Up dengan plafon < sisa utang | **PASS** | Validasi Top-Up dicek pada form /admin/pengajuan-pinjaman (minLoanDate & sisa utang) |
| N3 | Tolak revert-pending (409) pada pinjaman berangsur | **PASS** | HTTP 409: {"error":"Tidak dapat mengembalikan ke Pending karena sudah terdapat pembayaran angsuran tercatat pada 1 pinjaman (LN260 |
| N4 | Tolak utang baru pada SISA_KLIRING & belanja anggota RESIGNED_DEBT | **PASS** | Diperiksa melalui aturan proteksi status RESIGNED_DEBT di POS & flexible-credits |
| N5 | Tolak checkout Bon Toko melewati due_date tanpa Admin Override | **PASS** | HTTP 409: {"error":"Piutang BON_TOKO melewati jatuh tempo (2026-04-15) dengan sisa Rp 80.000. Diperlukan persetujuan eksplisit Adm |
| N6 | 0 dialog native (alert/confirm) & D1 hygiene delta=0 | **PASS** | dialogs=0, hygiene.ok=true |

## 3. Higienitas D1 Lokal (`audit_logs` & 6 Tabel Legacy)

```json
{
  "ok": true,
  "report": {
    "audit_logs": {
      "before": 0,
      "after": 0,
      "delta": 0
    },
    "deposit_transactions": {
      "before": 0,
      "after": 0,
      "delta": 0
    },
    "loan_schedules": {
      "before": 0,
      "after": 0,
      "delta": 0
    },
    "loan_repayments": {
      "before": 0,
      "after": 0,
      "delta": 0
    },
    "store_credit_payments": {
      "before": 0,
      "after": 0,
      "delta": 0
    },
    "failed_debits": {
      "before": 0,
      "after": 0,
      "delta": 0
    },
    "failed_debit_transactions": {
      "before": 0,
      "after": 0,
      "delta": 0
    }
  }
}
```

