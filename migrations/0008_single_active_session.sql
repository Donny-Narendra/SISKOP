-- Migration: 0008_single_active_session.sql
-- Single Active Session: kolom active_session_id pada tabel users (mutasi hanya saat login/logout/setup)
ALTER TABLE users ADD COLUMN active_session_id TEXT;
