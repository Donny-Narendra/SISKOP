# Laporan Simulasi Audit UI 12 Bulan (Januari–Desember 2026)

- **Tanggal Eksekusi**: 2026-12-19T06:42:29.021Z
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
| 2026-07 | 22.450.000 | 22.450.000 | 22.450.000 | 22.450.000 | 21.900.000 | 550.000 | 0 | BALANCE 100% • Aktiva = Passiva |
| 2026-08 | 26.200.000 | 26.200.000 | 26.200.000 | 26.200.000 | 25.500.000 | 700.000 | 0 | BALANCE 100% • Aktiva = Passiva |
| 2026-09 | 27.550.000 | 27.550.000 | 27.550.000 | 27.550.000 | 26.800.000 | 750.000 | 0 | BALANCE 100% • Aktiva = Passiva |
| 2026-10 | 31.050.000 | 31.050.000 | 31.050.000 | 31.050.000 | 30.300.000 | 750.000 | 0 | BALANCE 100% • Aktiva = Passiva |
| 2026-11 | 34.650.000 | 34.650.000 | 34.650.000 | 34.650.000 | 33.800.000 | 850.000 | 0 | BALANCE 100% • Aktiva = Passiva |
| 2026-12 | 38.100.000 | 38.100.000 | 38.100.000 | 38.100.000 | 37.100.000 | 1.000.000 | 0 | BALANCE 100% • Aktiva = Passiva |

## 2. Audit Konsistensi 3 Mesin (`/admin/audit-orphan`)

- Hasil 4 Kartu: `{"engine1_loans":0,"engine2_deposits":0,"engine3_flexible_credits":0,"cash_flow_integrity":0}`
- Screenshot: `e2e\reports\screenshots\audit-orphan-2026.png`

## 3. Laporan Keuangan & Tutup Buku RAT 2026

- Laporan Keuangan 2026 (Des filter, Neraca YTD): Kas 35.000.000=true, Total 38.100.000=true, Talangan=300000, Simpanan=37100000, SHU YTD=1000000, Modal Awal 0=true
- Screenshot: `e2e\reports\screenshots\laporan-keuangan-2026.png`
- Tutup Buku RAT 2026: Toggle ACCRUAL/REALIZED_CASH=true, Ex-Member PENDING_RAT Pill=true, Bon Toko Offset Toggle=true
- Screenshot: `e2e\reports\screenshots\tutup-buku-2026.png`

## 4. Higienitas D1 Lokal (`audit_logs` & 6 Tabel Legacy)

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

## 5. Temuan / Catatan Objektif

- Tidak ditemukan penyimpangan; seluruh 12 bulan & verifikasi akhir tahun lulus.
