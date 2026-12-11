-- Migration: 0012_fiscal_monthly_summaries.sql
-- Phase 110: Tabel agregat bulanan fiscal_monthly_summaries dengan composite PK (fiscal_year, period_month)
-- Mengikuti aturan Cloudflare D1 Efficiency:
--   - Composite PRIMARY KEY (fiscal_year, period_month), zero secondary indexes (minimalkan write amplification)
--   - Dirty-flag needs_recalc untuk lazy cascade recalculate dari bulan terdampak

CREATE TABLE IF NOT EXISTS fiscal_monthly_summaries (
  fiscal_year INTEGER NOT NULL,
  period_month INTEGER NOT NULL CHECK (period_month BETWEEN 1 AND 12),
  opening_cash INTEGER NOT NULL DEFAULT 0,
  cash_in INTEGER NOT NULL DEFAULT 0,
  cash_out INTEGER NOT NULL DEFAULT 0,
  closing_cash INTEGER NOT NULL DEFAULT 0,
  closing_loan_receivable INTEGER NOT NULL DEFAULT 0,
  closing_bon_receivable INTEGER NOT NULL DEFAULT 0,
  closing_member_savings INTEGER NOT NULL DEFAULT 0,
  closing_supplier_debt INTEGER NOT NULL DEFAULT 0,
  monthly_revenue INTEGER NOT NULL DEFAULT 0,
  monthly_cogs INTEGER NOT NULL DEFAULT 0,
  monthly_loan_margin INTEGER NOT NULL DEFAULT 0,
  monthly_expenses INTEGER NOT NULL DEFAULT 0,
  monthly_net_shu INTEGER NOT NULL DEFAULT 0,
  ytd_net_shu INTEGER NOT NULL DEFAULT 0,
  needs_recalc INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (fiscal_year, period_month)
);
