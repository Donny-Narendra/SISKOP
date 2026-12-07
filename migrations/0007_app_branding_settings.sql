ALTER TABLE cooperative_settings ADD COLUMN app_short_name TEXT NOT NULL DEFAULT 'SISKOP';
ALTER TABLE cooperative_settings ADD COLUMN app_full_name TEXT NOT NULL DEFAULT 'Sistem Informasi Manajemen Koperasi';
ALTER TABLE cooperative_settings ADD COLUMN app_subtitle TEXT NOT NULL DEFAULT 'Koperasi Digital Mandiri';
ALTER TABLE cooperative_settings ADD COLUMN app_version_text TEXT NOT NULL DEFAULT 'SISKOP v1.0.0';
ALTER TABLE cooperative_settings ADD COLUMN app_logo_url TEXT;
