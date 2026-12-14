# Master Roadmap 5 Fase — Arsitektur 3 Mesin "1 Baris + JSON" SISKOP

> **Status:** Fase 1–5 ✅ Complete (Seluruh Peta Jalan 5 Fase Arsitektur 3 Mesin "1 Baris + JSON" Selesai & Terverifikasi Lokal)  
> **Pola Migrasi:** Expand → Backfill → Switch → Archive  
> **Target Database:** Cloudflare D1 (`siskop-db`, migrasi lokal `0014`–`0018` `--local` only hingga persetujuan eksplisit `--remote`)

---

## Aturan Non-Negosiabel & Kunci Terminologi

1. **Zero `audit_logs`**: **0 Query & 0 Row Writes ke `audit_logs`** di seluruh kode baru.
2. **Migrasi Lokal Only**: Seluruh eksekusi migrasi dan backfill hanya pada `--local` (`npx wrangler d1 migrations apply siskop-db --local`). DILARANG `--remote`.
3. **Standar Tipe Data D1**: Nominal Rupiah `INTEGER`, boolean `INTEGER` (`0`/`1`), tanggal & JSON `TEXT` (ISO-8601).
4. **Kunci Terminologi Operasional**:
   - Pembatalan centang lunas hasil batch (~20 anggota) pada Pinjaman Berjadwal dan Simpanan WAJIB wajib menggunakan istilah **"cancel pembayaran"** (DILARANG menggunakan istilah "gagal debet").
   - Istilah **"Gagal Debet (Dana Talangan)"** (`DANA_TALANGAN`) khusus digunakan untuk jenis piutang bergulir pada Mesin 3 (`flexible_credits`).

---

## Aturan Bisnis Terkunci (Seluruh 5 Fase)

### 1. Mesin 1 — Pinjaman Berjadwal (`loans`)
- 1 baris per akad, 0% bunga, tenor hingga 200 bulan (atau batas `tenor_maksimal` master), tanpa membuat baris jadwal fisik (`loan_schedules` tidak lagi ditulis setelah cutover Fase 3).
- Mendukung pinjaman paralel beda `loan_type_code` pada `member_id` yang sama, namun melarang duplikat `ACTIVE` pada jenis yang sama via partial unique index `uq_loans_active_member_type`.
- Angsuran selalu utuh per termin (FIFO dari bulan tertua), mendukung batch + **cancel pembayaran** dengan 1 baris kas konsolidasi.
- *Top-Up* kompensasi menutup akad lama dalam 1 baris tulis (1 entri rentang di `payment_history_json`).
- Menyimpan `payment_history_json`, `yearly_summary_json` (arsip permanen), dan `monthly_summary_json` (utuh sejak tahun approval s/d bulan berjalan selama masih `ACTIVE`; diringkas/di-prune saat `PAID` dan tahun approval-nya sudah 0 akad `ACTIVE`).
- Cache lokal `IndexedDB` (`sync_versions: 'active_loans'`) khusus `status = 'ACTIVE'`.

### 2. Mesin 2 — Simpanan (`member_deposits`)
- 1 baris per `(member_id, deposit_type_code)` (`POKOK`, `WAJIB`, `BELANJA`, `LEBARAN`, dinamis mengikuti `deposit_types`).
- Kolom `usage_mode` pada `deposit_types`:
  - `TIDAK_DITARIK` (`POKOK`, `WAJIB`)
  - `KHUSUS_BELANJA_POS` (`BELANJA` — dilarang tarik tunai di `/admin/penarikan-simpanan` kecuali kliring resign; pemakaian POS atomik `WHERE id = ? AND balance >= ?` dan 0 baris ke `cash_flow`)
  - `PENCAIRAN_MASSAL` (`LEBARAN` — pencairan massal selalu 100% saldo terkumpul sehingga kembali ke Rp 0 per penerima, mendukung *cancel pencairan*, 1 baris kas konsolidasi)
- Menyimpan `yearly_summary_json` & `monthly_summary_json` yang memisahkan `in`, `out`, `end_bal`, dan `paid`.
- Cache lokal (`sync_versions: 'member_deposits'`) khusus `ACTIVE`.

### 3. Mesin 3 — Piutang Bergulir (`flexible_credits`)
- 1 tabel terpadu untuk `BON_TOKO`, `DANA_TALANGAN` (Gagal Debet), `BAYAR_SENDIRI`, dan `SISA_KLIRING`.
- Maksimal 1 baris `ACTIVE` per `(member_id, credit_type)` via partial unique index `uq_flexible_credits_active`.
- Khusus 3 jenis pertama: dapat ditambah tanpa melunasi utang sebelumnya (akumulasi `remaining_balance`), tidak ditagih bulanan, angsuran nominal bebas dicatat sebagai **Angsuran ke-n** (`installment_count`), dan `due_date` diinput manual setiap kali penambahan.
- Jika anggota sudah melewati `due_date` dan belum lunas, penambahan tetap diizinkan dengan persetujuan eksplisit Admin (merekam `overdue_override`, `prev_due`, `new_due`, `approved_by`, `reason` di `additions_json`).
- Saat `remaining_balance = 0`, siklus berubah menjadi `PAID` dan keluar dari cache lokal (`sync_versions: 'flexible_credits'`); pinjaman baru berikutnya membuka siklus baru mulai Angsuran ke-1.

### 4. Kliring & SHU Tahun Berjalan (`member_settlements` & `anggota`)
- Penutupan atomik 3 mesin ke Rp 0.
- Status `anggota` mendukung 3 tingkatan operasional: `ACTIVE`, `RESIGNED_DEBT` (defisit belum lunas, saldo simpanan 0, sisa utang dipindah ke 1 baris `SISA_KLIRING` di `flexible_credits` yang terkunci dari penambahan utang baru, keluar dari potong gaji/POS/Lebaran namun tetap tampil di Tabel 3B `/admin/tutup-bulan`), dan `RESIGNED` (tuntas; otomatis naik dari `RESIGNED_DEBT` saat `SISA_KLIRING` lunas Rp 0).
- **Catatan Audit Skema Fase 1:** Tabel `anggota` (`0002_members_savings_loans.sql`) saat ini memiliki CHECK constraint lama pada `membership_status IN ('ACTIVE','SUSPENDED','PENDING_RESIGNED','READY_TO_RESIGN','RESIGNED','BLOCKED')` dan `monthly_member_summaries.member_status IN ('ACTIVE','RESIGNED')`. Karena Fase 1 murni aditif (tanpa rebuild tabel `anggota` yang direferensikan banyak FK), perluasan CHECK constraint untuk menerima `'RESIGNED_DEBT'` dijadwalkan pada migrasi Fase 5 menggunakan table-rebuild aman (`PRAGMA foreign_keys = OFF`).
- Hak SHU tahun berjalan bagi anggota resign/pensiun tetap disisihkan: membekukan saldo simpanan terakhir apa adanya (`pokok`, `wajib`, `belanja`, `lebaran`, `total`) + YTD usaha di `member_settlements` sesaat sebelum dinolkan, agar dihitung pada RAT akhir tahun berjalan (sekaligus mengompensasi `SISA_KLIRING` bila masih `RESIGNED_DEBT`).

---

## Peta 5 Fase Eksekusi

| Fase | Nama | Fokus Utama | Status |
|---|---|---|---|
| **Fase 1** | Fondasi, Skema Aditif, Pure Engines, & Backfill Rp 0 | Roadmap GSD, `0017_three_engine_schema_expand.sql` (`--local`), `sync_versions` 3 mesin, 3 pure TS engines (`src/shared/engines/`) + Vitest, skrip backfill idempoten + gerbang rekonsiliasi selisih **Rp 0** | ✅ Complete |
| **Fase 2** | Cutover Mesin 2 — Simpanan (`member_deposits`) | Migrasi endpoint setoran batch + **cancel pembayaran**, POS Belanja atomik (0 baris `cash_flow`), Pencairan Massal Lebaran 100% + cancel pencairan, cache lokal `member_deposits` | ✅ Complete |
| **Fase 3** | Cutover Mesin 1 — Pinjaman Berjadwal (`loans`) | Stop tulis `loan_schedules`, jadwal virtual 1..200, angsuran FIFO batch + **cancel pembayaran**, Top-Up 1 baris rentang, pruning arsip `monthly_summary_json`, cache lokal `active_loans` | ✅ Complete |
| **Fase 4** | Cutover Mesin 3 — Piutang Bergulir (`flexible_credits`) | Penyatuan `BON_TOKO`, `DANA_TALANGAN`, `BAYAR_SENDIRI`, akumulasi + manual `due_date` + overdue Admin override, Angsuran ke-n, siklus `PAID`, cache lokal `flexible_credits` | ✅ Complete |
| **Fase 5** | Kliring Atomik, `RESIGNED_DEBT`, SHU Tahun Berjalan, & Archive | Perluasan CHECK `RESIGNED_DEBT` (`0018` `--local`), penutupan atomik 3 mesin -> `SISA_KLIRING` + pembekuan SHU di `member_settlements`, Tabel 3B `/admin/tutup-bulan`, `Titipan SHU` & `KOMPENSASI_SHU` RAT + loan pruning, `7/7` E2E & rekonsiliasi **Rp 0** | ✅ Complete |
