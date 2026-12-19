# Laporan Simulasi Audit UI 12 Bulan — Diperluas 19 Persona & 7 Jalur Cicilan (2026)

- **Tanggal Eksekusi**: 2026-12-19T07:44:32.162Z
- **Target**: `http://127.0.0.1:8788` (`siskop-db --local`, 100% lokal)
- **Cakupan**: 19 persona (`P01`–`P19`), 2 Supplier (`S1`/`S2`), `SKU-UJI-C`, 7 jalur pembayaran cicilan, Kliring Defisit `P18`, Split POS 3 Metode, Parkir Nota & Z-Report
- **Dialog `window.alert` / `window.confirm`**: 0 (Target: 0)

## 1. Perbandingan Tutup Bulan (Jan–Des 2026)

| Periode | Aktiva Target | Aktiva Aktual | Passiva Target | Passiva Aktual | Simpanan Aktual | SHU YTD Aktual | Selisih Neraca | Status |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| 2026-01 | 7.600.000 | 7.600.000 | 7.600.000 | 7.600.000 | 7.600.000 | 0 | 0 | BALANCE 100% • Aktiva = Passiva |
| 2026-02 | 13.800.000 | 13.900.000 | 13.800.000 | 13.900.000 | 13.300.000 | 100.000 | 0 | BALANCE 100% • Aktiva = Passiva |
| 2026-03 | 13.550.000 | 14.050.000 | 13.550.000 | 14.050.000 | 13.400.000 | 150.000 | 0 | BALANCE 100% • Aktiva = Passiva |
| 2026-04 | 18.800.000 | 19.200.000 | 18.800.000 | 19.200.000 | 18.800.000 | 250.000 | 0 | BALANCE 100% • Aktiva = Passiva |
| 2026-05 | 24.130.000 | 24.430.000 | 24.130.000 | 24.430.000 | 23.800.000 | 580.000 | 0 | BALANCE 100% • Aktiva = Passiva |
| 2026-06 | 29.600.000 | 29.900.000 | 29.600.000 | 29.900.000 | 29.200.000 | 650.000 | 0 | BALANCE 100% • Aktiva = Passiva |

## 2. Audit Konsistensi 3 Mesin (`/admin/audit-orphan`)

- Belum tereksekusi.

## 3. Laporan Keuangan & Tutup Buku RAT 2026

- Laporan Keuangan belum tereksekusi.
- Tutup Buku belum tereksekusi.

## 4. Higienitas D1 Lokal (`audit_logs` & 6 Tabel Legacy)

```json
{
  "status": "not-run"
}
```

## 5. Temuan / Catatan Objektif

- **Execution Error**: `POS POS_BON_TOKO (P15 2026-07-09) failed: {"error":"Stok produk \"Gula Pasir Uji 4Kg\" tidak mencukupi. Tersedia: 0, diminta: 1."}

[2mexpect([22m[31mreceived[39m[2m).[22mtoBe[2m([22m[32mexpected[39m[2m) // Object.is equality[22m

Expected: [32mtrue[39m
Received: [31mfalse[39m`
- [F11 Retur Pembelian 2026-02-08] API status 400: {"error":"Biaya/harga beli per unit tidak boleh negatif."}
- Aktiva 2026-02 berbeda: Expected=13800000, Actual=13900000
- [F12 Pelunasan Hutang Supplier 2026-03-04] API status 405: null
- Aktiva 2026-03 berbeda: Expected=13550000, Actual=14050000
- Aktiva 2026-04 berbeda: Expected=18800000, Actual=19200000
- Aktiva 2026-05 berbeda: Expected=24130000, Actual=24430000
- [F27 BayarBonModal P13] gagal: {"ok":false,"data":{"error":"Nominal angsuran (30000) melebihi sisa piutang (10000)."}}
- Aktiva 2026-06 berbeda: Expected=29600000, Actual=29900000
- [F30 Kliring Defisit P18] status 400: {"error":"Tanggal jatuh tempo (due_date) wajib diisi manual untuk pengalihan defisit ke SISA_KLIRING.","code":"DUE_DATE_REQUIRED"}
