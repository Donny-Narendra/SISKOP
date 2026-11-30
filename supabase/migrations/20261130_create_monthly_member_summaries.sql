-- Migration: 20261130_create_monthly_member_summaries.sql
-- Description: Menambahkan 6 kolom YTD & opname pada public.monthly_closings serta membuat tabel
--              public.monthly_member_summaries untuk snapshot neraca & SHU per anggota per bulan
--              (mendukung Tutup Bulan Berjenjang / Roll-Forward & Lampiran Daftar Anggota).

-- 1. Ekstensi kolom YTD & dampak stock opname pada public.monthly_closings (idempoten)
ALTER TABLE public.monthly_closings
  ADD COLUMN IF NOT EXISTS monthly_opname_impact numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS ytd_revenue numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS ytd_cogs numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS ytd_financing_margin numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS ytd_opname_impact numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS ytd_opex numeric NOT NULL DEFAULT 0;

-- 2. Tabel Snapshot Bulanan per Anggota
CREATE TABLE IF NOT EXISTS public.monthly_member_summaries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  monthly_closing_id uuid REFERENCES public.monthly_closings(id) ON DELETE CASCADE,
  fiscal_year integer NOT NULL,
  period_month integer NOT NULL CHECK (period_month >= 1 AND period_month <= 12),
  member_id uuid NOT NULL REFERENCES public.anggota(id) ON DELETE CASCADE,
  member_nrp text NOT NULL,
  member_name text NOT NULL,
  member_status text NOT NULL DEFAULT 'ACTIVE' CHECK (member_status IN ('ACTIVE', 'RESIGNED')),

  -- Simpanan Pokok
  opening_pokok numeric NOT NULL DEFAULT 0,
  in_pokok numeric NOT NULL DEFAULT 0,
  out_pokok numeric NOT NULL DEFAULT 0,
  closing_pokok numeric NOT NULL DEFAULT 0,

  -- Simpanan Wajib
  opening_wajib numeric NOT NULL DEFAULT 0,
  in_wajib numeric NOT NULL DEFAULT 0,
  out_wajib numeric NOT NULL DEFAULT 0,
  closing_wajib numeric NOT NULL DEFAULT 0,

  -- Simpanan Belanja
  opening_belanja numeric NOT NULL DEFAULT 0,
  in_belanja numeric NOT NULL DEFAULT 0,
  out_belanja numeric NOT NULL DEFAULT 0,
  closing_belanja numeric NOT NULL DEFAULT 0,

  -- Simpanan Lebaran
  opening_lebaran numeric NOT NULL DEFAULT 0,
  in_lebaran numeric NOT NULL DEFAULT 0,
  out_lebaran numeric NOT NULL DEFAULT 0,
  closing_lebaran numeric NOT NULL DEFAULT 0,

  -- Total Simpanan Akhir Bulan
  closing_savings_total numeric NOT NULL DEFAULT 0,

  -- Piutang Pinjaman
  opening_loan numeric NOT NULL DEFAULT 0,
  new_loan numeric NOT NULL DEFAULT 0,
  paid_loan numeric NOT NULL DEFAULT 0,
  closing_loan numeric NOT NULL DEFAULT 0,

  -- Piutang Bon Toko
  opening_store_credit numeric NOT NULL DEFAULT 0,
  new_store_credit numeric NOT NULL DEFAULT 0,
  paid_store_credit numeric NOT NULL DEFAULT 0,
  closing_store_credit numeric NOT NULL DEFAULT 0,

  -- Kontribusi SHU Anggota
  monthly_shopping numeric NOT NULL DEFAULT 0,
  ytd_shopping numeric NOT NULL DEFAULT 0,
  monthly_loan_margin numeric NOT NULL DEFAULT 0,
  ytd_loan_margin numeric NOT NULL DEFAULT 0,

  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  UNIQUE (fiscal_year, period_month, member_id)
);

-- 3. Indeks eksplisit untuk jalur kueri & Foreign Key
CREATE INDEX IF NOT EXISTS idx_mms_year_month
  ON public.monthly_member_summaries (fiscal_year, period_month);

CREATE INDEX IF NOT EXISTS idx_mms_member_year_month
  ON public.monthly_member_summaries (member_id, fiscal_year, period_month);

CREATE INDEX IF NOT EXISTS idx_mms_closing_id
  ON public.monthly_member_summaries (monthly_closing_id);

CREATE INDEX IF NOT EXISTS idx_mms_year_month_status
  ON public.monthly_member_summaries (fiscal_year, period_month, member_status);

-- 4. Fungsi & Trigger updated_at idempoten
CREATE OR REPLACE FUNCTION public.set_monthly_member_summaries_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_monthly_member_summaries_updated_at ON public.monthly_member_summaries;
CREATE TRIGGER trg_monthly_member_summaries_updated_at
  BEFORE UPDATE ON public.monthly_member_summaries
  FOR EACH ROW
  EXECUTE FUNCTION public.set_monthly_member_summaries_updated_at();

-- 5. Row Level Security & Grants (mengikuti pola 037_create_monthly_closings.sql)
ALTER TABLE public.monthly_member_summaries ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Active staff can read monthly member summaries" ON public.monthly_member_summaries;
CREATE POLICY "Active staff can read monthly member summaries"
  ON public.monthly_member_summaries FOR SELECT
  USING ((SELECT public.is_active_staff()));

DROP POLICY IF EXISTS "Admins can manage monthly member summaries" ON public.monthly_member_summaries;
CREATE POLICY "Admins can manage monthly member summaries"
  ON public.monthly_member_summaries FOR ALL
  USING ((SELECT public.is_admin()))
  WITH CHECK ((SELECT public.is_admin()));

GRANT ALL ON TABLE public.monthly_member_summaries TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
