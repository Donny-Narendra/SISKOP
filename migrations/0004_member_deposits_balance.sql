-- Migration: 0004_member_deposits_balance.sql
-- Menambahkan kolom balance INTEGER pada member_deposits untuk guard saldo atomik saat penarikan simpanan
ALTER TABLE member_deposits ADD COLUMN balance INTEGER NOT NULL DEFAULT 0;
