-- Migration: 052_ensure_loan_effective_date_column.sql
-- Description: Memastikan kolom transaction_date DATE tersedia pada tabel public.loans
--              untuk mendukung pencatatan tanggal pengajuan / pencairan efektif (termasuk backdate audit).

ALTER TABLE public.loans
  ADD COLUMN IF NOT EXISTS transaction_date DATE DEFAULT CURRENT_DATE;
