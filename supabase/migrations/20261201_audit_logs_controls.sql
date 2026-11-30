-- Migration: 20261201_audit_logs_controls.sql
-- Description: Menambahkan kontrol suspend/resume pencatatan public.audit_logs pada koperasi_profile,
--              guard pada trigger audit (termasuk universal BEFORE INSERT guard pada audit_logs),
--              serta RPC aman clear_all_audit_logs.

-- 1. Tambahkan kolom pengaturan audit_logging_enabled pada public.koperasi_profile
ALTER TABLE public.koperasi_profile
  ADD COLUMN IF NOT EXISTS audit_logging_enabled BOOLEAN NOT NULL DEFAULT true;

UPDATE public.koperasi_profile
SET audit_logging_enabled = true
WHERE audit_logging_enabled IS NULL;

COMMENT ON COLUMN public.koperasi_profile.audit_logging_enabled
  IS 'Status pencatatan otomatis ke public.audit_logs (true = aktif, false = ditangguhkan sementara saat impor massal).';

-- 2. Fungsi helper SQL untuk mengecek apakah pencatatan audit_logs sedang aktif
CREATE OR REPLACE FUNCTION public.is_audit_logging_enabled()
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
DECLARE
  v_enabled BOOLEAN := true;
BEGIN
  -- Cek session override lokal jika ada
  IF current_setting('app.skip_audit_logs', true) = 'true' THEN
    RETURN false;
  END IF;

  -- Baca dari tabel pengaturan koperasi_profile (baris tunggal id = 1)
  SELECT COALESCE(audit_logging_enabled, true)
  INTO v_enabled
  FROM public.koperasi_profile
  WHERE id = 1
  LIMIT 1;

  RETURN COALESCE(v_enabled, true);
EXCEPTION
  WHEN OTHERS THEN
    RETURN true;
END;
$$;

GRANT EXECUTE ON FUNCTION public.is_audit_logging_enabled() TO authenticated, anon;

-- 3. Perbarui fungsi trigger log_deposit_transaction_changes dengan guard suspend audit
CREATE OR REPLACE FUNCTION public.log_deposit_transaction_changes()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_audit_logging_enabled() THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RETURN NEW;
  END IF;

  IF (TG_OP = 'DELETE') THEN
    -- Mencegah pencatatan ganda jika log pembatalan telah dicatat oleh aplikasi dalam rentang 10 detik terakhir
    IF EXISTS (
      SELECT 1 FROM public.audit_logs
      WHERE table_name = 'deposit_transactions'
        AND action = 'DELETE'
        AND record_id = OLD.id::text
        AND created_at >= (NOW() - INTERVAL '10 seconds')
    ) THEN
      RETURN OLD;
    END IF;

    INSERT INTO public.audit_logs (
      table_name,
      action,
      record_id,
      entity_name,
      entity_id,
      old_data,
      performed_by,
      notes,
      created_at
    ) VALUES (
      'deposit_transactions',
      'DELETE',
      OLD.id::text,
      'deposit_transactions',
      OLD.member_deposit_id,
      row_to_json(OLD)::jsonb,
      auth.uid(),
      COALESCE(OLD.description, 'Penghapusan / Batal Centang Simpanan'),
      TIMEZONE('utc'::text, NOW())
    );
    RETURN OLD;
  END IF;

  RETURN NEW;
END;
$$;

-- 4. Universal BEFORE INSERT guard pada public.audit_logs agar seluruh trigger, RPC, dan insert langsung
--    melewatkan penulisan ke audit_logs secara bersih saat mode suspend aktif.
CREATE OR REPLACE FUNCTION public.guard_audit_logs_when_suspended()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Tetap izinkan pencatatan meta-audit pembersihan & perubahan status suspend
  IF NEW.table_name = 'audit_logs' AND NEW.action IN ('CLEAR', 'SUSPEND_TOGGLE') THEN
    RETURN NEW;
  END IF;

  IF NOT public.is_audit_logging_enabled() THEN
    RETURN NULL;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_audit_logs_suspend ON public.audit_logs;
CREATE TRIGGER trg_guard_audit_logs_suspend
BEFORE INSERT ON public.audit_logs
FOR EACH ROW EXECUTE FUNCTION public.guard_audit_logs_when_suspended();

-- 5. RPC aman untuk membersihkan seluruh isi public.audit_logs dan mencatat 1 baris penanda akuntabilitas
CREATE OR REPLACE FUNCTION public.clear_all_audit_logs(
  p_performed_by UUID DEFAULT NULL,
  p_performer_name TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_deleted_count BIGINT := 0;
BEGIN
  -- Otorisasi role: wajib admin jika dipanggil melalui PostgREST JWT (bukan service_role / SQL Editor)
  IF NULLIF(current_setting('request.jwt.claim.role', true), '') IS NOT NULL
     AND current_setting('request.jwt.claim.role', true) <> 'service_role'
     AND COALESCE(auth.jwt() -> 'app_metadata' ->> 'role', '') <> 'admin' THEN
    RAISE EXCEPTION 'Unauthorized: Hanya admin yang diizinkan membersihkan audit_logs.';
  END IF;

  SELECT COUNT(*) INTO v_deleted_count FROM public.audit_logs;

  DELETE FROM public.audit_logs WHERE true;

  INSERT INTO public.audit_logs (
    table_name,
    action,
    record_id,
    entity_name,
    performed_by,
    performer_name,
    notes,
    created_at
  ) VALUES (
    'audit_logs',
    'CLEAR',
    'ALL',
    'audit_logs',
    COALESCE(p_performed_by, auth.uid()),
    NULLIF(TRIM(COALESCE(p_performer_name, '')), ''),
    'Seluruh riwayat audit_logs dibersihkan oleh admin melalui menu Pengaturan',
    TIMEZONE('utc'::text, NOW())
  );

  RETURN jsonb_build_object(
    'success', true,
    'deleted_count', v_deleted_count,
    'remaining_count', 1
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.clear_all_audit_logs(UUID, TEXT) TO authenticated;
