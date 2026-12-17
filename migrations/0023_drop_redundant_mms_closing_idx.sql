-- Migration 0023: Drop redundant idx_mms_closing_id on monthly_member_summaries
-- All queries filter by (fiscal_year, period_month) via sqlite_autoindex_monthly_member_summaries_2.
-- Dropping this unused index reduces write amplification by 20% (5x -> 4x per member row).
DROP INDEX IF EXISTS idx_mms_closing_id;
