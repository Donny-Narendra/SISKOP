-- Migration: 20261201_effective_period_transaction_date.sql
-- Description: Menyelaraskan pembukuan mutasi simpanan (deposit_transactions) dan arus kas (cash_flow)
--              menggunakan tanggal efektif periode terbayar (transaction_date DATE) berbasis (for_year, for_month),
--              terpisah dari waktu input aktual (created_at), lengkap dengan backfill historis, indeks, dan trigger.

-- 1. Pastikan kolom transaction_date DATE tersedia pada deposit_transactions dan cash_flow
ALTER TABLE public.deposit_transactions
  ADD COLUMN IF NOT EXISTS transaction_date DATE;

ALTER TABLE public.cash_flow
  ADD COLUMN IF NOT EXISTS transaction_date DATE;

-- 2. Backfill deposit_transactions.transaction_date berdasarkan periode terbayar (for_year, for_month)
UPDATE public.deposit_transactions
SET transaction_date = (make_date(for_year, for_month, 1) + INTERVAL '1 month - 1 day')::date
WHERE transaction_type = 'deposit'
  AND for_year BETWEEN 1900 AND 2100
  AND for_month BETWEEN 1 AND 12
  AND transaction_date IS DISTINCT FROM (make_date(for_year, for_month, 1) + INTERVAL '1 month - 1 day')::date;

UPDATE public.deposit_transactions
SET transaction_date = COALESCE((created_at AT TIME ZONE 'Asia/Jakarta')::date, CURRENT_DATE)
WHERE transaction_date IS NULL;

ALTER TABLE public.deposit_transactions
  ALTER COLUMN transaction_date SET DEFAULT CURRENT_DATE,
  ALTER COLUMN transaction_date SET NOT NULL;

-- 3. Backfill cash_flow.transaction_date dalam 4 pass deterministik
-- Pass 1: Tautan UUID langsung reference_id -> deposit_transactions.id
UPDATE public.cash_flow AS cf
SET transaction_date = dt.transaction_date
FROM public.deposit_transactions AS dt
WHERE cf.reference_id IS NOT NULL
  AND cf.reference_id::text = dt.id::text
  AND dt.transaction_type = 'deposit'
  AND dt.for_year BETWEEN 1900 AND 2100
  AND dt.for_month BETWEEN 1 AND 12
  AND cf.transaction_date IS DISTINCT FROM dt.transaction_date;

-- Pass 2: Tautan nomor kwitansi (KW-SETOR-... / KSYYYY-XXXX) pada kategori setoran simpanan
WITH receipt_matches AS (
  SELECT
    cf.id AS cash_flow_id,
    MAX(dt.transaction_date) AS effective_date
  FROM public.cash_flow AS cf
  CROSS JOIN LATERAL (
    SELECT UPPER(
      COALESCE(
        (regexp_match(COALESCE(cf.description, ''), '(KW-SETOR-[A-Za-z0-9/-]+|KS[0-9]{4}-[0-9]{4,})', 'i'))[1],
        (regexp_match(COALESCE(cf.reference_id::text, ''), '(KW-SETOR-[A-Za-z0-9/-]+|KS[0-9]{4}-[0-9]{4,})', 'i'))[1]
      )
    ) AS receipt_token
  ) AS tok
  JOIN public.deposit_transactions AS dt
    ON UPPER(COALESCE(dt.reference_no, '')) = tok.receipt_token
  WHERE cf.transaction_date IS NULL
    AND tok.receipt_token IS NOT NULL
    AND UPPER(REPLACE(COALESCE(cf.category, ''), ' ', '_')) IN ('SETORAN_ANGGOTA', 'SETORAN_SIMPANAN', 'SIMPANAN')
    AND dt.transaction_type = 'deposit'
    AND dt.for_year BETWEEN 1900 AND 2100
    AND dt.for_month BETWEEN 1 AND 12
  GROUP BY cf.id
)
UPDATE public.cash_flow AS cf
SET transaction_date = rm.effective_date
FROM receipt_matches AS rm
WHERE cf.id = rm.cash_flow_id
  AND cf.transaction_date IS NULL;

-- Pass 3: Ekstraksi token periode eksplisit ([Jan 2026] / [Jan-26] / (Januari 2026)) pada deskripsi setoran / pembatalan
WITH parsed_period_cf AS (
  SELECT
    cf.id AS cash_flow_id,
    CASE LOWER(m[1])
      WHEN 'jan' THEN 1 WHEN 'januari' THEN 1
      WHEN 'feb' THEN 2 WHEN 'februari' THEN 2
      WHEN 'mar' THEN 3 WHEN 'maret' THEN 3
      WHEN 'apr' THEN 4 WHEN 'april' THEN 4
      WHEN 'mei' THEN 5 WHEN 'may' THEN 5
      WHEN 'jun' THEN 6 WHEN 'juni' THEN 6
      WHEN 'jul' THEN 7 WHEN 'juli' THEN 7
      WHEN 'ags' THEN 8 WHEN 'agu' THEN 8 WHEN 'aug' THEN 8 WHEN 'agustus' THEN 8
      WHEN 'sep' THEN 9 WHEN 'september' THEN 9
      WHEN 'okt' THEN 10 WHEN 'oct' THEN 10 WHEN 'oktober' THEN 10
      WHEN 'nov' THEN 11 WHEN 'november' THEN 11
      WHEN 'des' THEN 12 WHEN 'dec' THEN 12 WHEN 'desember' THEN 12
      ELSE NULL
    END AS parsed_month,
    CASE
      WHEN LENGTH(m[2]) = 2 THEN 2000 + m[2]::integer
      ELSE m[2]::integer
    END AS parsed_year
  FROM public.cash_flow AS cf
  CROSS JOIN LATERAL regexp_match(
    COALESCE(cf.description, ''),
    '[\[\(]\s*(Jan|Januari|Feb|Februari|Mar|Maret|Apr|April|Mei|May|Jun|Juni|Jul|Juli|Ags|Agu|Aug|Agustus|Sep|September|Okt|Oct|Oktober|Nov|November|Des|Dec|Desember)[-\s]+([0-9]{2}|[0-9]{4})\s*[\]\)]',
    'i'
  ) AS m
  WHERE cf.transaction_date IS NULL
    AND UPPER(REPLACE(COALESCE(cf.category, ''), ' ', '_')) IN (
      'SETORAN_ANGGOTA',
      'SETORAN_SIMPANAN',
      'SIMPANAN',
      'KOREKSI_PEMBATALAN',
      'PEMBATALAN_SETORAN',
      'KOREKSI_PEMBATALAN_SETORAN'
    )
)
UPDATE public.cash_flow AS cf
SET transaction_date = (make_date(pp.parsed_year, pp.parsed_month, 1) + INTERVAL '1 month - 1 day')::date
FROM parsed_period_cf AS pp
WHERE cf.id = pp.cash_flow_id
  AND cf.transaction_date IS NULL
  AND pp.parsed_year BETWEEN 1900 AND 2100
  AND pp.parsed_month BETWEEN 1 AND 12;

-- Pass 4: Fallback seluruh baris cash_flow lain ke tanggal Asia/Jakarta dari created_at
UPDATE public.cash_flow
SET transaction_date = COALESCE((created_at AT TIME ZONE 'Asia/Jakarta')::date, CURRENT_DATE)
WHERE transaction_date IS NULL;

ALTER TABLE public.cash_flow
  ALTER COLUMN transaction_date SET DEFAULT CURRENT_DATE,
  ALTER COLUMN transaction_date SET NOT NULL;

-- 4. Indeks performa filter & agregasi laporan berbasis transaction_date
CREATE INDEX IF NOT EXISTS idx_deposit_transactions_tx_date
  ON public.deposit_transactions (transaction_date);

CREATE INDEX IF NOT EXISTS idx_cash_flow_tx_date
  ON public.cash_flow (transaction_date);

CREATE INDEX IF NOT EXISTS idx_cash_flow_tx_date_dir_cat
  ON public.cash_flow (transaction_date, direction, category);

-- 5. Trigger otomatis menjaga konsistensi transaction_date pada deposit_transactions
CREATE OR REPLACE FUNCTION public.sync_deposit_transaction_effective_date()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.transaction_type = 'deposit'
     AND NEW.for_year BETWEEN 1900 AND 2100
     AND NEW.for_month BETWEEN 1 AND 12 THEN
    NEW.transaction_date := (make_date(NEW.for_year, NEW.for_month, 1) + INTERVAL '1 month - 1 day')::date;
  ELSIF NEW.transaction_date IS NULL THEN
    NEW.transaction_date := COALESCE((NEW.created_at AT TIME ZONE 'Asia/Jakarta')::date, CURRENT_DATE);
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_deposit_tx_effective_period_date ON public.deposit_transactions;
CREATE TRIGGER trg_deposit_tx_effective_period_date
  BEFORE INSERT OR UPDATE OF transaction_type, for_year, for_month, transaction_date
  ON public.deposit_transactions
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_deposit_transaction_effective_date();

NOTIFY pgrst, 'reload schema';
