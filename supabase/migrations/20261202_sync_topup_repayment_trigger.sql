-- ============================================================================
-- Migration: 20261202_sync_topup_repayment_trigger.sql
-- Purpose:   Preserve exact transaction_date (= new loan transaction_date)
--            for 'Kompensasi Top-Up' / 'TOPUP_COMPENSATION' rows in
--            public.loan_repayments without snapping to end-of-month.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.sync_loan_repayment_effective_date()
RETURNS TRIGGER AS $$
DECLARE
  v_due_date DATE;
BEGIN
  IF UPPER(REGEXP_REPLACE(COALESCE(NEW.payment_method::text, ''), '\s+', ' ', 'g')) NOT IN (
    'POTONG_SIMPANAN_KLIRING',
    'TOPUP_COMPENSATION',
    'KOMPENSASI TOP-UP',
    'KOMPENSASI_TOP_UP',
    'KOMPENSASI_TOPUP'
  ) THEN
    IF (NEW.period_year IS NULL OR NEW.period_month IS NULL) AND NEW.schedule_id IS NOT NULL THEN
      SELECT due_date INTO v_due_date
      FROM public.loan_schedules
      WHERE id = NEW.schedule_id;

      IF v_due_date IS NOT NULL THEN
        NEW.period_year := COALESCE(NEW.period_year, EXTRACT(YEAR FROM v_due_date)::INTEGER);
        NEW.period_month := COALESCE(NEW.period_month, EXTRACT(MONTH FROM v_due_date)::INTEGER);
      END IF;
    END IF;

    IF NEW.period_year BETWEEN 1900 AND 2100
       AND NEW.period_month BETWEEN 1 AND 12 THEN
      NEW.transaction_date := (make_date(NEW.period_year, NEW.period_month, 1) + INTERVAL '1 month - 1 day')::date;
    END IF;
  END IF;

  IF NEW.transaction_date IS NULL THEN
    NEW.transaction_date := COALESCE(
      (NEW.payment_date AT TIME ZONE 'Asia/Jakarta')::date,
      (NEW.created_at AT TIME ZONE 'Asia/Jakarta')::date,
      CURRENT_DATE
    );
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_loan_repayments_effective_period_date ON public.loan_repayments;
CREATE TRIGGER trg_loan_repayments_effective_period_date
  BEFORE INSERT OR UPDATE OF schedule_id, period_year, period_month, transaction_date, payment_method
  ON public.loan_repayments
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_loan_repayment_effective_date();

NOTIFY pgrst, 'reload schema';
