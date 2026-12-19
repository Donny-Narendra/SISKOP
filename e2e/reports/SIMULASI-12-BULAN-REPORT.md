# Laporan Simulasi Audit UI 12 Bulan (Januari–Desember 2026)

- **Tanggal Eksekusi**: 2026-12-19T04:29:07.777Z
- **Target**: `http://127.0.0.1:8788` (`siskop-db --local`, 100% lokal)
- **Dialog `window.alert` / `window.confirm`**: 0 (Target: 0)

## 1. Perbandingan Tutup Bulan (Jan–Des 2026)

| Periode | Aktiva Target | Aktiva Aktual | Passiva Target | Passiva Aktual | Simpanan Aktual | SHU YTD Aktual | Selisih Neraca | Status |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| 2026-01 | 4.800.000 | 4.800.000 | 4.800.000 | 4.800.000 | 4.800.000 | 0 | 0 | BALANCE 100% • Aktiva = Passiva |
| 2026-02 | 8.500.000 | 8.500.000 | 8.500.000 | 8.500.000 | 8.400.000 | 100.000 | 0 | BALANCE 100% • Aktiva = Passiva |
| 2026-03 | 8.650.000 | 8.650.000 | 8.650.000 | 8.650.000 | 8.500.000 | 150.000 | 0 | BALANCE 100% • Aktiva = Passiva |
| 2026-04 | 12.050.000 | 12.050.000 | 12.050.000 | 12.050.000 | 11.800.000 | 250.000 | 0 | BALANCE 100% • Aktiva = Passiva |
| 2026-05 | 15.280.000 | 15.280.000 | 15.280.000 | 15.280.000 | 14.800.000 | 480.000 | 0 | BALANCE 100% • Aktiva = Passiva |
| 2026-06 | 18.650.000 | 18.650.000 | 18.650.000 | 18.650.000 | 18.100.000 | 550.000 | 0 | BALANCE 100% • Aktiva = Passiva |
| 2026-07 | 23.350.000 | 22.450.000 | 23.350.000 | 22.450.000 | 21.900.000 | 550.000 | 0 | BALANCE 100% • Aktiva = Passiva |
| 2026-08 | 27.100.000 | 26.200.000 | 27.100.000 | 26.200.000 | 25.500.000 | 700.000 | 0 | BALANCE 100% • Aktiva = Passiva |
| 2026-09 | 28.450.000 | 27.550.000 | 28.450.000 | 27.550.000 | 26.800.000 | 750.000 | 0 | BALANCE 100% • Aktiva = Passiva |
| 2026-10 | 31.950.000 | 31.050.000 | 31.950.000 | 31.050.000 | 30.300.000 | 750.000 | 0 | BALANCE 100% • Aktiva = Passiva |
| 2026-11 | 35.550.000 | 34.650.000 | 35.550.000 | 34.650.000 | 33.800.000 | 850.000 | 0 | BALANCE 100% • Aktiva = Passiva |
| 2026-12 | 39.000.000 | 38.100.000 | 39.000.000 | 38.100.000 | 37.100.000 | 1.000.000 | 0 | BALANCE 100% • Aktiva = Passiva |

## 2. Audit Konsistensi 3 Mesin (`/admin/audit-orphan`)

- Hasil 4 Kartu: `{"engine1_loans":0,"engine2_deposits":0,"engine3_flexible_credits":0,"cash_flow_integrity":0}`
- Screenshot: `e2e\reports\screenshots\audit-orphan-2026.png`

## 3. Laporan Keuangan & Tutup Buku RAT 2026

- Laporan Keuangan 2026: Kas 35.900.000=false, Total 39.000.000=false
- Screenshot: `e2e\reports\screenshots\laporan-keuangan-2026.png`
- Tutup Buku RAT 2026: Toggle ACCRUAL/REALIZED_CASH=true, Ex-Member PENDING_RAT Pill=true, Bon Toko Offset Toggle=true
- Screenshot: `e2e\reports\screenshots\tutup-buku-2026.png`

## 4. Higienitas D1 Lokal (`audit_logs` & 6 Tabel Legacy)

```json
{
  "status": "not-run"
}
```

## 5. Temuan / Catatan Objektif

- **Execution Error**: `Command failed: node e2e/scripts/d1-sim-env.mjs verify-hygiene
[FAIL] Non-zero delta detected in audit_logs or legacy tables!
`
- Aktiva 2026-07 berbeda: Expected=23350000, Actual=22450000
- Simpanan 2026-07 berbeda: Expected=22800000, Actual=21900000
- Aktiva 2026-08 berbeda: Expected=27100000, Actual=26200000
- Simpanan 2026-08 berbeda: Expected=26400000, Actual=25500000
- Aktiva 2026-09 berbeda: Expected=28450000, Actual=27550000
- Simpanan 2026-09 berbeda: Expected=27700000, Actual=26800000
- Aktiva 2026-10 berbeda: Expected=31950000, Actual=31050000
- Simpanan 2026-10 berbeda: Expected=31200000, Actual=30300000
- Aktiva 2026-11 berbeda: Expected=35550000, Actual=34650000
- Simpanan 2026-11 berbeda: Expected=34700000, Actual=33800000
- Aktiva 2026-12 berbeda: Expected=39000000, Actual=38100000
- Simpanan 2026-12 berbeda: Expected=38000000, Actual=37100000
