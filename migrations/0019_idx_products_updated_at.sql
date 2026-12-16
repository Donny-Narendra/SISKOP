-- Migration: 0019_idx_products_updated_at.sql
-- Phase 120: Index pada products(updated_at) untuk delta row sync (?updated_after=) tanpa full table scan
CREATE INDEX IF NOT EXISTS idx_products_updated_at ON products (updated_at);
