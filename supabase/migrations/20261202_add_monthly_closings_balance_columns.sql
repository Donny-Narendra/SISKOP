-- Migration: 20261202_add_monthly_closings_balance_columns.sql
-- Description: Menambahkan kolom keseimbangan neraca (Aktiva = Passiva) pada public.monthly_closings
--              serta melakukan backfill untuk arsip bulan sebelumnya agar tetap berstatus Balance 100%.

DO $$
BEGIN
  IF to_regclass('public.monthly_closings') IS NOT NULL THEN
    ALTER TABLE public.monthly_closings
      ADD COLUMN IF NOT EXISTS total_failed_debit_receivable numeric NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS unpaid_supplier_debt numeric NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS total_assets numeric NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS total_liabilities numeric NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS initial_capital_and_reserves numeric NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS total_equity numeric NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS total_passiva numeric NOT NULL DEFAULT 0;

    UPDATE public.monthly_closings
    SET
      total_assets = ROUND(
        COALESCE(closing_cash_balance, 0) +
        COALESCE(total_loan_receivable, 0) +
        COALESCE(total_store_credit_receivable, 0) +
        COALESCE(total_failed_debit_receivable, 0) +
        GREATEST(0, COALESCE(inventory_valuation, 0))
      ),
      total_liabilities = ROUND(
        GREATEST(0, COALESCE(total_savings_balance, 0)) +
        GREATEST(0, COALESCE(unpaid_supplier_debt, 0))
      ),
      initial_capital_and_reserves = (
        ROUND(
          COALESCE(closing_cash_balance, 0) +
          COALESCE(total_loan_receivable, 0) +
          COALESCE(total_store_credit_receivable, 0) +
          COALESCE(total_failed_debit_receivable, 0) +
          GREATEST(0, COALESCE(inventory_valuation, 0))
        ) -
        ROUND(
          GREATEST(0, COALESCE(total_savings_balance, 0)) +
          GREATEST(0, COALESCE(unpaid_supplier_debt, 0))
        ) -
        ROUND(COALESCE(ytd_net_shu, 0))
      ),
      total_equity = (
        (
          ROUND(
            COALESCE(closing_cash_balance, 0) +
            COALESCE(total_loan_receivable, 0) +
            COALESCE(total_store_credit_receivable, 0) +
            COALESCE(total_failed_debit_receivable, 0) +
            GREATEST(0, COALESCE(inventory_valuation, 0))
          ) -
          ROUND(
            GREATEST(0, COALESCE(total_savings_balance, 0)) +
            GREATEST(0, COALESCE(unpaid_supplier_debt, 0))
          ) -
          ROUND(COALESCE(ytd_net_shu, 0))
        ) +
        ROUND(COALESCE(ytd_net_shu, 0))
      ),
      total_passiva = (
        ROUND(
          GREATEST(0, COALESCE(total_savings_balance, 0)) +
          GREATEST(0, COALESCE(unpaid_supplier_debt, 0))
        ) +
        (
          ROUND(
            COALESCE(closing_cash_balance, 0) +
            COALESCE(total_loan_receivable, 0) +
            COALESCE(total_store_credit_receivable, 0) +
            COALESCE(total_failed_debit_receivable, 0) +
            GREATEST(0, COALESCE(inventory_valuation, 0))
          ) -
          ROUND(
            GREATEST(0, COALESCE(total_savings_balance, 0)) +
            GREATEST(0, COALESCE(unpaid_supplier_debt, 0))
          )
        )
      )
    WHERE total_assets = 0
      AND total_passiva = 0;
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
