# Laporan Simulasi Audit UI 12 Bulan — Diperluas 19 Persona & 7 Jalur Cicilan (2026)

- **Tanggal Eksekusi**: 2026-12-19T08:14:22.473Z
- **Target**: `http://127.0.0.1:8788` (`siskop-db --local`, 100% lokal)
- **Cakupan**: 19 persona (`P01`–`P19`), 2 Supplier (`S1`/`S2`), `SKU-UJI-C`, 7 jalur pembayaran cicilan, Kliring Defisit `P18`, Split POS 3 Metode, Parkir Nota & Z-Report
- **Dialog `window.alert` / `window.confirm`**: 0 (Target: 0)

## 1. Perbandingan Tutup Bulan (Jan–Des 2026)

| Periode | Aktiva Target | Aktiva Aktual | Passiva Target | Passiva Aktual | Simpanan Aktual | SHU YTD Aktual | Selisih Neraca | Status |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| 2026-01 | 7.600.000 | 7.600.000 | 7.600.000 | 7.600.000 | 7.600.000 | 0 | 0 | BALANCE 100% • Aktiva = Passiva |
| 2026-02 | 13.800.000 | 13.800.000 | 13.800.000 | 13.800.000 | 13.300.000 | 100.000 | 0 | BALANCE 100% • Aktiva = Passiva |
| 2026-03 | 13.550.000 | 13.950.000 | 13.550.000 | 13.950.000 | 13.400.000 | 150.000 | 0 | BALANCE 100% • Aktiva = Passiva |
| 2026-04 | 18.800.000 | 19.200.000 | 18.800.000 | 19.200.000 | 18.800.000 | 250.000 | 0 | BALANCE 100% • Aktiva = Passiva |
| 2026-05 | 24.130.000 | 24.530.000 | 24.130.000 | 24.530.000 | 23.800.000 | 580.000 | 0 | BALANCE 100% • Aktiva = Passiva |
| 2026-06 | 29.600.000 | 30.000.000 | 29.600.000 | 30.000.000 | 29.200.000 | 650.000 | 0 | BALANCE 100% • Aktiva = Passiva |
| 2026-07 | 33.620.000 | 34.020.000 | 33.620.000 | 34.020.000 | 33.200.000 | 670.000 | 0 | BALANCE 100% • Aktiva = Passiva |
| 2026-08 | 39.170.000 | 39.570.000 | 39.170.000 | 39.570.000 | 38.600.000 | 820.000 | 0 | BALANCE 100% • Aktiva = Passiva |
| 2026-09 | 42.320.000 | 42.720.000 | 42.320.000 | 42.720.000 | 41.700.000 | 870.000 | 0 | BALANCE 100% • Aktiva = Passiva |
| 2026-10 | 47.620.000 | 48.020.000 | 47.620.000 | 48.020.000 | 47.000.000 | 870.000 | 0 | BALANCE 100% • Aktiva = Passiva |
| 2026-11 | 53.020.000 | 53.420.000 | 53.020.000 | 53.420.000 | 52.300.000 | 970.000 | 0 | BALANCE 100% • Aktiva = Passiva |
| 2026-12 | 58.270.000 | 58.670.000 | 58.270.000 | 58.670.000 | 57.400.000 | 1.120.000 | 0 | BALANCE 100% • Aktiva = Passiva |

## 2. Audit Konsistensi 3 Mesin (`/admin/audit-orphan`)

- Hasil 4 Kartu: `{"engine1_loans":0,"engine2_deposits":0,"engine3_flexible_credits":0,"cash_flow_integrity":0}`
- Screenshot: `e2e\reports\screenshots\audit-orphan-2026.png`

## 3. Laporan Keuangan & Tutup Buku RAT 2026

- Laporan Keuangan 2026 (Des filter): Kas Target Rp 54.520.000=false, Aktiva=Rp 58.670.000, Passiva=Rp 58.670.000, Seimbang=true, Talangan=Rp 300.000, Simpanan=Rp 57.400.000, SHU YTD=Rp 1.120.000, Modal Awal=Rp -350.000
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

- [F12 Pelunasan Hutang Supplier 2026-03-04] API status 405: null
- Aktiva 2026-03 berbeda: Expected=13550000, Actual=13950000
- Aktiva 2026-04 berbeda: Expected=18800000, Actual=19200000
- Aktiva 2026-05 berbeda: Expected=24130000, Actual=24530000
- Aktiva 2026-06 berbeda: Expected=29600000, Actual=30000000
- Aktiva 2026-07 berbeda: Expected=33620000, Actual=34020000
- Aktiva 2026-08 berbeda: Expected=39170000, Actual=39570000
- Aktiva 2026-09 berbeda: Expected=42320000, Actual=42720000
- Aktiva 2026-10 berbeda: Expected=47620000, Actual=48020000
- Aktiva 2026-11 berbeda: Expected=53020000, Actual=53420000
- Aktiva 2026-12 berbeda: Expected=58270000, Actual=58670000
