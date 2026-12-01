-- Migration: 20261201_failed_debit_effective_period_transaction_date.sql
-- Description: Menyelaraskan pembukuan mutasi Gagal Debet / Dana Talangan
--              (failed_debits & failed_debit_transactions), arus kas (cash_flow),
--              serta snapshot Tutup Bulan (monthly_closings & monthly_member_summaries)
--              agar menggunakan tanggal efektif periode pembukuan (period_year, period_month, transaction_date DATE),
--              terpisah dari waktu input aktual (created_at).

-- ============================================================================
-- 1. Kolom, Backfill, Indeks, & Trigger pada public.failed_debit_transactions
-- ============================================================================
ALTER TABLE public.failed_debit_transactions
  ADD COLUMN IF NOT EXISTS period_year INTEGER,
  ADD COLUMN IF NOT EXISTS period_month INTEGER,
  ADD COLUMN IF NOT EXISTS transaction_date DATE;

-- Pass 1: Baris yang sudah memiliki period_year & period_month valid -> akhir bulan periode tersebut
UPDATE public.failed_debit_transactions
SET transaction_date = (make_date(period_year, period_month, 1) + INTERVAL '1 month - 1 day')::date
WHERE period_year BETWEEN 1900 AND 2100
  AND period_month BETWEEN 1 AND 12
  AND transaction_date IS DISTINCT FROM (make_date(period_year, period_month, 1) + INTERVAL '1 month - 1 day')::date;

-- Pass 2: Fallback ke tx_date atau tanggal Asia/Jakarta dari created_at
UPDATE public.failed_debit_transactions
SET transaction_date = COALESCE(
  tx_date,
  (created_at AT TIME ZONE 'Asia/Jakarta')::date,
  CURRENT_DATE
)
WHERE transaction_date IS NULL;

-- Pass 3: Turunkan period_year & period_month dari transaction_date bila belum terisi
UPDATE public.failed_debit_transactions
SET
  period_year = COALESCE(period_year, EXTRACT(YEAR FROM transaction_date)::INTEGER),
  period_month = COALESCE(period_month, EXTRACT(MONTH FROM transaction_date)::INTEGER)
WHERE period_year IS NULL OR period_month IS NULL;

ALTER TABLE public.failed_debit_transactions
  ALTER COLUMN transaction_date SET DEFAULT CURRENT_DATE,
  ALTER COLUMN transaction_date SET NOT NULL;

CREATE INDEX IF NOT EXISTS idx_failed_debit_tx_transaction_date
  ON public.failed_debit_transactions (transaction_date);

CREATE INDEX IF NOT EXISTS idx_failed_debit_tx_period_ym
  ON public.failed_debit_transactions (period_year, period_month);

CREATE INDEX IF NOT EXISTS idx_failed_debit_tx_member_tx_date
  ON public.failed_debit_transactions (member_id, transaction_date);

CREATE OR REPLACE FUNCTION public.sync_failed_debit_tx_effective_period_date()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.period_year BETWEEN 1900 AND 2100
     AND NEW.period_month BETWEEN 1 AND 12
     AND (
       NEW.transaction_date IS NULL
       OR (
         TG_OP = 'UPDATE'
         AND (
           NEW.period_year IS DISTINCT FROM OLD.period_year
           OR NEW.period_month IS DISTINCT FROM OLD.period_month
         )
         AND NEW.transaction_date IS NOT DISTINCT FROM OLD.transaction_date
       )
     ) THEN
    NEW.transaction_date := (make_date(NEW.period_year, NEW.period_month, 1) + INTERVAL '1 month - 1 day')::date;
  END IF;

  IF NEW.transaction_date IS NULL THEN
    NEW.transaction_date := COALESCE(
      NEW.tx_date,
      (NEW.created_at AT TIME ZONE 'Asia/Jakarta')::date,
      CURRENT_DATE
    );
  END IF;

  IF NEW.tx_date IS NULL THEN
    NEW.tx_date := NEW.transaction_date;
  END IF;

  IF NEW.period_year IS NULL
     OR NEW.period_month IS NULL
     OR (TG_OP = 'UPDATE' AND NEW.transaction_date IS DISTINCT FROM OLD.transaction_date) THEN
    NEW.period_year := EXTRACT(YEAR FROM NEW.transaction_date)::INTEGER;
    NEW.period_month := EXTRACT(MONTH FROM NEW.transaction_date)::INTEGER;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = public;

DROP TRIGGER IF EXISTS trg_failed_debit_tx_effective_period_date ON public.failed_debit_transactions;
CREATE TRIGGER trg_failed_debit_tx_effective_period_date
  BEFORE INSERT OR UPDATE OF tx_date, period_year, period_month, transaction_date
  ON public.failed_debit_transactions
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_failed_debit_tx_effective_period_date();

-- ============================================================================
-- 2. Kolom, Backfill, Indeks, & Trigger pada public.failed_debits
-- ============================================================================
ALTER TABLE public.failed_debits
  ADD COLUMN IF NOT EXISTS period_year INTEGER,
  ADD COLUMN IF NOT EXISTS period_month INTEGER,
  ADD COLUMN IF NOT EXISTS transaction_date DATE;

-- Pass 1: Baris yang sudah memiliki period_year & period_month valid -> akhir bulan periode tersebut
UPDATE public.failed_debits
SET transaction_date = (make_date(period_year, period_month, 1) + INTERVAL '1 month - 1 day')::date
WHERE period_year BETWEEN 1900 AND 2100
  AND period_month BETWEEN 1 AND 12
  AND transaction_date IS DISTINCT FROM (make_date(period_year, period_month, 1) + INTERVAL '1 month - 1 day')::date;

-- Pass 2: Turunkan dari transaksi awal (disbursement paling awal) pada failed_debit_transactions
WITH earliest_tx AS (
  SELECT DISTINCT ON (fdt.failed_debit_id)
    fdt.failed_debit_id,
    fdt.transaction_date AS eff_date
  FROM public.failed_debit_transactions AS fdt
  WHERE fdt.transaction_date IS NOT NULL
  ORDER BY fdt.failed_debit_id, (fdt.tx_type = 'disbursement') DESC, fdt.transaction_date ASC, fdt.created_at ASC
)
UPDATE public.failed_debits AS fd
SET transaction_date = et.eff_date
FROM earliest_tx AS et
WHERE fd.id = et.failed_debit_id
  AND fd.transaction_date IS NULL
  AND et.eff_date IS NOT NULL;

-- Pass 3: Fallback ke tanggal Asia/Jakarta dari created_at
UPDATE public.failed_debits
SET transaction_date = COALESCE((created_at AT TIME ZONE 'Asia/Jakarta')::date, CURRENT_DATE)
WHERE transaction_date IS NULL;

-- Pass 4: Turunkan period_year & period_month dari transaction_date bila belum terisi
UPDATE public.failed_debits
SET
  period_year = COALESCE(period_year, EXTRACT(YEAR FROM transaction_date)::INTEGER),
  period_month = COALESCE(period_month, EXTRACT(MONTH FROM transaction_date)::INTEGER)
WHERE period_year IS NULL OR period_month IS NULL;

ALTER TABLE public.failed_debits
  ALTER COLUMN transaction_date SET DEFAULT CURRENT_DATE,
  ALTER COLUMN transaction_date SET NOT NULL;

CREATE INDEX IF NOT EXISTS idx_failed_debits_transaction_date
  ON public.failed_debits (transaction_date);

CREATE INDEX IF NOT EXISTS idx_failed_debits_period_ym
  ON public.failed_debits (period_year, period_month);

CREATE OR REPLACE FUNCTION public.sync_failed_debit_effective_period_date()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.period_year BETWEEN 1900 AND 2100
     AND NEW.period_month BETWEEN 1 AND 12
     AND (
       NEW.transaction_date IS NULL
       OR (
         TG_OP = 'UPDATE'
         AND (
           NEW.period_year IS DISTINCT FROM OLD.period_year
           OR NEW.period_month IS DISTINCT FROM OLD.period_month
         )
         AND NEW.transaction_date IS NOT DISTINCT FROM OLD.transaction_date
       )
     ) THEN
    NEW.transaction_date := (make_date(NEW.period_year, NEW.period_month, 1) + INTERVAL '1 month - 1 day')::date;
  END IF;

  IF NEW.transaction_date IS NULL THEN
    NEW.transaction_date := COALESCE(
      (NEW.created_at AT TIME ZONE 'Asia/Jakarta')::date,
      CURRENT_DATE
    );
  END IF;

  IF NEW.period_year IS NULL
     OR NEW.period_month IS NULL
     OR (TG_OP = 'UPDATE' AND NEW.transaction_date IS DISTINCT FROM OLD.transaction_date) THEN
    NEW.period_year := EXTRACT(YEAR FROM NEW.transaction_date)::INTEGER;
    NEW.period_month := EXTRACT(MONTH FROM NEW.transaction_date)::INTEGER;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = public;

DROP TRIGGER IF EXISTS trg_failed_debits_effective_period_date ON public.failed_debits;
CREATE TRIGGER trg_failed_debits_effective_period_date
  BEFORE INSERT OR UPDATE OF period_year, period_month, transaction_date
  ON public.failed_debits
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_failed_debit_effective_period_date();

-- ============================================================================
-- 3. Selaraskan public.cash_flow.transaction_date untuk Mutasi Gagal Debet
-- ============================================================================
ALTER TABLE public.cash_flow
  ADD COLUMN IF NOT EXISTS transaction_date DATE;

-- Pass 1: Tautan UUID langsung reference_id -> failed_debit_transactions.id
UPDATE public.cash_flow AS cf
SET transaction_date = fdt.transaction_date
FROM public.failed_debit_transactions AS fdt
WHERE cf.reference_id IS NOT NULL
  AND cf.reference_id::text = fdt.id::text
  AND UPPER(REPLACE(TRIM(COALESCE(cf.category, '')), ' ', '_')) IN ('TALANGAN_GAGAL_DEBET', 'PELUNASAN_GAGAL_DEBET')
  AND cf.transaction_date IS DISTINCT FROM fdt.transaction_date;

-- Pass 2: PELUNASAN_GAGAL_DEBET melalui token nomor kwitansi (KW-GD-...) pada deskripsi
WITH receipt_matches AS (
  SELECT
    cf.id AS cash_flow_id,
    MAX(fdt.transaction_date) AS effective_date
  FROM public.cash_flow AS cf
  CROSS JOIN LATERAL (
    SELECT UPPER(
      (regexp_match(COALESCE(cf.description, ''), '(KW-GD-[A-Za-z0-9/-]+)', 'i'))[1]
    ) AS receipt_token
  ) AS tok
  JOIN public.failed_debit_transactions AS fdt
    ON UPPER(COALESCE(fdt.receipt_number, '')) = tok.receipt_token
   AND fdt.tx_type = 'payment'
  WHERE tok.receipt_token IS NOT NULL
    AND LOWER(COALESCE(cf.direction::text, '')) = 'in'
    AND UPPER(REPLACE(TRIM(COALESCE(cf.category, '')), ' ', '_')) = 'PELUNASAN_GAGAL_DEBET'
  GROUP BY cf.id
)
UPDATE public.cash_flow AS cf
SET transaction_date = rm.effective_date
FROM receipt_matches AS rm
WHERE cf.id = rm.cash_flow_id
  AND rm.effective_date IS NOT NULL
  AND cf.transaction_date IS DISTINCT FROM rm.effective_date;

-- Pass 3: PELUNASAN_GAGAL_DEBET lainnya yang reference_id -> failed_debits.id (cocokkan nominal & kedekatan waktu)
WITH matched_payments AS (
  SELECT
    cf.id AS cash_flow_id,
    COALESCE(
      (
        SELECT fdt.transaction_date
        FROM public.failed_debit_transactions AS fdt
        WHERE fdt.failed_debit_id = fd.id
          AND fdt.tx_type = 'payment'
        ORDER BY
          (ROUND(fdt.amount) = ROUND(ABS(cf.amount))) DESC,
          ABS(EXTRACT(EPOCH FROM (fdt.created_at - cf.created_at))) ASC
        LIMIT 1
      ),
      fd.transaction_date
    ) AS effective_date
  FROM public.cash_flow AS cf
  JOIN public.failed_debits AS fd
    ON cf.reference_id IS NOT NULL
   AND cf.reference_id::text = fd.id::text
  WHERE LOWER(COALESCE(cf.direction::text, '')) = 'in'
    AND UPPER(REPLACE(TRIM(COALESCE(cf.category, '')), ' ', '_')) = 'PELUNASAN_GAGAL_DEBET'
    AND COALESCE((regexp_match(COALESCE(cf.description, ''), '(KW-GD-[A-Za-z0-9/-]+)', 'i'))[1], '') = ''
)
UPDATE public.cash_flow AS cf
SET transaction_date = mp.effective_date
FROM matched_payments AS mp
WHERE cf.id = mp.cash_flow_id
  AND mp.effective_date IS NOT NULL
  AND cf.transaction_date IS DISTINCT FROM mp.effective_date;

-- Pass 4: TALANGAN_GAGAL_DEBET yang reference_id -> failed_debits.id (cocokkan disbursement/topup terdekat)
WITH matched_talangan AS (
  SELECT
    cf.id AS cash_flow_id,
    COALESCE(
      (
        SELECT fdt.transaction_date
        FROM public.failed_debit_transactions AS fdt
        WHERE fdt.failed_debit_id = fd.id
          AND fdt.tx_type IN ('disbursement', 'topup')
        ORDER BY
          (ROUND(fdt.amount) = ROUND(ABS(cf.amount))) DESC,
          ABS(EXTRACT(EPOCH FROM (fdt.created_at - cf.created_at))) ASC
        LIMIT 1
      ),
      fd.transaction_date
    ) AS effective_date
  FROM public.cash_flow AS cf
  JOIN public.failed_debits AS fd
    ON cf.reference_id IS NOT NULL
   AND cf.reference_id::text = fd.id::text
  WHERE LOWER(COALESCE(cf.direction::text, '')) = 'out'
    AND UPPER(REPLACE(TRIM(COALESCE(cf.category, '')), ' ', '_')) = 'TALANGAN_GAGAL_DEBET'
)
UPDATE public.cash_flow AS cf
SET transaction_date = mt.effective_date
FROM matched_talangan AS mt
WHERE cf.id = mt.cash_flow_id
  AND mt.effective_date IS NOT NULL
  AND cf.transaction_date IS DISTINCT FROM mt.effective_date;

-- ============================================================================
-- 4. Ekstensi Kolom Piutang Gagal Debet pada Tutup Bulan (Idempoten)
-- ============================================================================
DO $$
BEGIN
  IF to_regclass('public.monthly_closings') IS NOT NULL THEN
    ALTER TABLE public.monthly_closings
      ADD COLUMN IF NOT EXISTS total_failed_debit_receivable NUMERIC NOT NULL DEFAULT 0;
  END IF;

  IF to_regclass('public.monthly_member_summaries') IS NOT NULL THEN
    ALTER TABLE public.monthly_member_summaries
      ADD COLUMN IF NOT EXISTS opening_failed_debit NUMERIC NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS new_failed_debit NUMERIC NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS paid_failed_debit NUMERIC NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS closing_failed_debit NUMERIC NOT NULL DEFAULT 0;
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
