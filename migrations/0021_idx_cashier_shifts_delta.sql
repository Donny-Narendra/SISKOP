-- Migration: 0021_idx_cashier_shifts_delta.sql
-- Phase 122: Partial indexes untuk delta sync cashier_shifts (status open & closed_at)
CREATE INDEX IF NOT EXISTS idx_cashier_shifts_open_status ON cashier_shifts (status) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS idx_cashier_shifts_closed_at ON cashier_shifts (closed_at) WHERE closed_at IS NOT NULL;
