# Laporan Simulasi Audit UI 12 Bulan — Diperluas 19 Persona & 7 Jalur Cicilan (2026)

- **Tanggal Eksekusi**: 2026-12-19T07:21:39.658Z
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
| 2026-05 | 24.130.000 | 24.430.000 | 24.130.000 | 24.430.000 | 23.900.000 | 480.000 | 0 | BALANCE 100% • Aktiva = Passiva |
| 2026-06 | 29.600.000 | 29.900.000 | 29.600.000 | 29.900.000 | 29.300.000 | 550.000 | 0 | BALANCE 100% • Aktiva = Passiva |
| 2026-07 | 33.620.000 | 35.520.000 | 33.620.000 | 35.520.000 | 34.900.000 | 570.000 | 0 | BALANCE 100% • Aktiva = Passiva |
| 2026-08 | 39.170.000 | 41.070.000 | 39.170.000 | 41.070.000 | 40.300.000 | 720.000 | 0 | BALANCE 100% • Aktiva = Passiva |
| 2026-09 | 42.320.000 | 44.220.000 | 42.320.000 | 44.220.000 | 43.400.000 | 770.000 | 0 | BALANCE 100% • Aktiva = Passiva |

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

- **Execution Error**: `Loan repayment (P16_BRG_1, 1 terms) failed: {"error":"Seluruh termin angsuran untuk pinjaman ini sudah lunas."}

[2mexpect([22m[31mreceived[39m[2m).[22mtoBe[2m([22m[32mexpected[39m[2m) // Object.is equality[22m

Expected: [32mtrue[39m
Received: [31mfalse[39m`
- [F11 Retur Pembelian 2026-02-08] API status 400: {"error":"return_type harus bernilai BARANG_RUSAK atau PIUTANG_PENGGANTIAN."}
- Aktiva 2026-02 berbeda: Expected=13800000, Actual=13900000
- [F12 Pelunasan Hutang Supplier 2026-03-04] API status 405: null
- Aktiva 2026-03 berbeda: Expected=13550000, Actual=14050000
- [BUG TEMUAN F25 DetailPinjaman] src/pages/admin/DetailPinjaman.tsx baris 547 & 574 menggunakan default prop `initialSchedules = []` di dalam dependency array `useEffect`, menyebabkan infinite refetch loop `GET /api/loans/:id` saat halaman dibuka.
- Aktiva 2026-04 berbeda: Expected=18800000, Actual=19200000
- [F15 Split POS 3 Metode 2026-05-22] gagal: {"error":"Nominal pembayaran (Rp 0) kurang dari total belanja (Rp 210.000)."}
- [F15 Checkout Non-Anggota 2026-05-22] gagal
- Aktiva 2026-05 berbeda: Expected=24130000, Actual=24430000
- Simpanan 2026-05 berbeda: Expected=23800000, Actual=23900000
- [F27 BayarBonModal P13] gagal: {"ok":false,"error":"No active BON_TOKO for P13"}
- Aktiva 2026-06 berbeda: Expected=29600000, Actual=29900000
- Simpanan 2026-06 berbeda: Expected=29200000, Actual=29300000
- [F30 Kliring Defisit P18] status 400: {"error":"Mode penyelesaian defisit (PAY_NOW atau INSTALLMENT) wajib dipilih ketika kewajiban melebihi simpanan.","code":"DEFICIT_MODE_REQUIRED"}
- Aktiva 2026-07 berbeda: Expected=33620000, Actual=35520000
- Simpanan 2026-07 berbeda: Expected=33200000, Actual=34900000
- [F26 SISA_KLIRING P18 2026-08-11] gagal: {"ok":false,"error":"Active SISA_KLIRING not found for P18"}
- Aktiva 2026-08 berbeda: Expected=39170000, Actual=41070000
- Simpanan 2026-08 berbeda: Expected=38600000, Actual=40300000
- [F26 SISA_KLIRING P18 2026-09-08] gagal: {"ok":false,"error":"Active SISA_KLIRING not found for P18"}
- Aktiva 2026-09 berbeda: Expected=42320000, Actual=44220000
- Simpanan 2026-09 berbeda: Expected=41700000, Actual=43400000
