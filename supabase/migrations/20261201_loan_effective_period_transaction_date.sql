-- Migration: 20261201_loan_effective_period_transaction_date.sql
-- Description: Menyelaraskan pembukuan mutasi pinjaman (loans), angsuran (loan_repayments / loan_installments),
--              arus kas (cash_flow), serta RPC atomik pinjaman agar menggunakan tanggal efektif periode
--              terbayar/pencairan (period_year, period_month, transaction_date DATE), lengkap dengan backfill,
--              indeks, dan trigger otomatis.

-- 1. Tambahkan kolom tanggal efektif & periode pada loans, loan_repayments, cash_flow, dan loan_installments (opsional)
ALTER TABLE public.loans
  ADD COLUMN IF NOT EXISTS transaction_date DATE;

ALTER TABLE public.loan_repayments
  ADD COLUMN IF NOT EXISTS period_year INTEGER,
  ADD COLUMN IF NOT EXISTS period_month INTEGER,
  ADD COLUMN IF NOT EXISTS transaction_date DATE;

ALTER TABLE public.cash_flow
  ADD COLUMN IF NOT EXISTS transaction_date DATE;

DO $$
BEGIN
  IF to_regclass('public.loan_installments') IS NOT NULL THEN
    ALTER TABLE public.loan_installments
      ADD COLUMN IF NOT EXISTS period_year INTEGER,
      ADD COLUMN IF NOT EXISTS period_month INTEGER,
      ADD COLUMN IF NOT EXISTS transaction_date DATE;
  END IF;
END $$;

-- 2. Backfill public.loans.transaction_date secara defensif berdasarkan kolom yang tersedia
DO $$
DECLARE
  v_expr_parts TEXT[] := ARRAY[]::TEXT[];
  v_col_rec RECORD;
  v_coalesce_expr TEXT;
BEGIN
  FOR v_col_rec IN
    SELECT column_name, data_type
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'loans'
      AND column_name IN ('disbursed_at', 'start_date', 'approved_at', 'created_at')
    ORDER BY CASE column_name
      WHEN 'disbursed_at' THEN 1
      WHEN 'start_date' THEN 2
      WHEN 'approved_at' THEN 3
      WHEN 'created_at' THEN 4
      ELSE 5
    END
  LOOP
    IF v_col_rec.data_type ILIKE '%with time zone%' THEN
      v_expr_parts := array_append(
        v_expr_parts,
        format('(%I AT TIME ZONE ''Asia/Jakarta'')::date', v_col_rec.column_name)
      );
    ELSE
      v_expr_parts := array_append(
        v_expr_parts,
        format('%I::date', v_col_rec.column_name)
      );
    END IF;
  END LOOP;

  v_expr_parts := array_append(v_expr_parts, 'CURRENT_DATE');
  v_coalesce_expr := 'COALESCE(' || array_to_string(v_expr_parts, ', ') || ')';

  EXECUTE format(
    'UPDATE public.loans SET transaction_date = %s WHERE transaction_date IS NULL',
    v_coalesce_expr
  );
END $$;

ALTER TABLE public.loans
  ALTER COLUMN transaction_date SET DEFAULT CURRENT_DATE,
  ALTER COLUMN transaction_date SET NOT NULL;

-- 3. Backfill period_year, period_month, dan transaction_date pada public.loan_repayments
-- Pass 1: Turunkan period_year & period_month dari loan_schedules.due_date untuk cicilan reguler/migrasi
UPDATE public.loan_repayments AS lr
SET
  period_year = COALESCE(lr.period_year, EXTRACT(YEAR FROM ls.due_date)::INTEGER),
  period_month = COALESCE(lr.period_month, EXTRACT(MONTH FROM ls.due_date)::INTEGER)
FROM public.loan_schedules AS ls
WHERE lr.schedule_id = ls.id
  AND ls.due_date IS NOT NULL
  AND UPPER(COALESCE(lr.payment_method::text, '')) NOT IN ('POTONG_SIMPANAN_KLIRING', 'TOPUP_COMPENSATION')
  AND (lr.period_year IS NULL OR lr.period_month IS NULL);

-- Pass 2: Set transaction_date ke hari terakhir bulan periode terbayar untuk cicilan berperiode valid
UPDATE public.loan_repayments
SET transaction_date = (make_date(period_year, period_month, 1) + INTERVAL '1 month - 1 day')::date
WHERE period_year BETWEEN 1900 AND 2100
  AND period_month BETWEEN 1 AND 12
  AND UPPER(COALESCE(payment_method::text, '')) NOT IN ('POTONG_SIMPANAN_KLIRING', 'TOPUP_COMPENSATION')
  AND transaction_date IS DISTINCT FROM (make_date(period_year, period_month, 1) + INTERVAL '1 month - 1 day')::date;

-- Pass 3: Fallback aman untuk kliring, top-up kompensasi, atau baris tanpa jadwal terkait
DO $$
DECLARE
  v_expr_parts TEXT[] := ARRAY[]::TEXT[];
  v_col_rec RECORD;
  v_coalesce_expr TEXT;
BEGIN
  FOR v_col_rec IN
    SELECT column_name, data_type
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'loan_repayments'
      AND column_name IN ('payment_date', 'created_at')
    ORDER BY CASE column_name
      WHEN 'payment_date' THEN 1
      WHEN 'created_at' THEN 2
      ELSE 3
    END
  LOOP
    IF v_col_rec.data_type ILIKE '%with time zone%' THEN
      v_expr_parts := array_append(
        v_expr_parts,
        format('(%I AT TIME ZONE ''Asia/Jakarta'')::date', v_col_rec.column_name)
      );
    ELSE
      v_expr_parts := array_append(
        v_expr_parts,
        format('%I::date', v_col_rec.column_name)
      );
    END IF;
  END LOOP;

  v_expr_parts := array_append(v_expr_parts, 'CURRENT_DATE');
  v_coalesce_expr := 'COALESCE(' || array_to_string(v_expr_parts, ', ') || ')';

  EXECUTE format(
    'UPDATE public.loan_repayments SET transaction_date = %s WHERE transaction_date IS NULL',
    v_coalesce_expr
  );
END $$;

ALTER TABLE public.loan_repayments
  ALTER COLUMN transaction_date SET DEFAULT CURRENT_DATE,
  ALTER COLUMN transaction_date SET NOT NULL;

-- 4. Backfill opsional untuk tabel legacy public.loan_installments bila tersedia
DO $$
DECLARE
  v_has_for_year BOOLEAN := FALSE;
  v_has_for_month BOOLEAN := FALSE;
  v_has_due_date BOOLEAN := FALSE;
  v_has_payment_date BOOLEAN := FALSE;
  v_has_created_at BOOLEAN := FALSE;
  v_fallback_parts TEXT[] := ARRAY[]::TEXT[];
BEGIN
  IF to_regclass('public.loan_installments') IS NULL THEN
    RETURN;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'loan_installments' AND column_name = 'for_year'
  ) INTO v_has_for_year;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'loan_installments' AND column_name = 'for_month'
  ) INTO v_has_for_month;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'loan_installments' AND column_name = 'due_date'
  ) INTO v_has_due_date;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'loan_installments' AND column_name = 'payment_date'
  ) INTO v_has_payment_date;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'loan_installments' AND column_name = 'created_at'
  ) INTO v_has_created_at;

  IF v_has_for_year AND v_has_for_month THEN
    EXECUTE '
      UPDATE public.loan_installments
      SET
        period_year = COALESCE(period_year, for_year),
        period_month = COALESCE(period_month, for_month)
      WHERE (period_year IS NULL OR period_month IS NULL)
        AND for_year BETWEEN 1900 AND 2100
        AND for_month BETWEEN 1 AND 12
    ';
  END IF;

  IF v_has_due_date THEN
    EXECUTE '
      UPDATE public.loan_installments
      SET
        period_year = COALESCE(period_year, EXTRACT(YEAR FROM due_date)::INTEGER),
        period_month = COALESCE(period_month, EXTRACT(MONTH FROM due_date)::INTEGER)
      WHERE (period_year IS NULL OR period_month IS NULL)
        AND due_date IS NOT NULL
    ';
  END IF;

  EXECUTE '
    UPDATE public.loan_installments
    SET transaction_date = (make_date(period_year, period_month, 1) + INTERVAL ''1 month - 1 day'')::date
    WHERE period_year BETWEEN 1900 AND 2100
      AND period_month BETWEEN 1 AND 12
      AND transaction_date IS DISTINCT FROM (make_date(period_year, period_month, 1) + INTERVAL ''1 month - 1 day'')::date
  ';

  IF v_has_payment_date THEN
    v_fallback_parts := array_append(v_fallback_parts, 'payment_date::date');
  END IF;
  IF v_has_created_at THEN
    v_fallback_parts := array_append(v_fallback_parts, '(created_at AT TIME ZONE ''Asia/Jakarta'')::date');
  END IF;
  v_fallback_parts := array_append(v_fallback_parts, 'CURRENT_DATE');

  EXECUTE format(
    'UPDATE public.loan_installments SET transaction_date = COALESCE(%s) WHERE transaction_date IS NULL',
    array_to_string(v_fallback_parts, ', ')
  );

  EXECUTE '
    ALTER TABLE public.loan_installments
      ALTER COLUMN transaction_date SET DEFAULT CURRENT_DATE,
      ALTER COLUMN transaction_date SET NOT NULL
  ';

  EXECUTE '
    CREATE INDEX IF NOT EXISTS idx_loan_installments_tx_date
      ON public.loan_installments (transaction_date)
  ';

  EXECUTE '
    CREATE INDEX IF NOT EXISTS idx_loan_installments_period_ym
      ON public.loan_installments (period_year, period_month)
  ';
END $$;

-- 5. Selaraskan public.cash_flow.transaction_date untuk mutasi pencairan & angsuran pinjaman
-- Pass 1: Pencairan pinjaman & pembiayaan barang (direction = 'out', reference_id = loans.id)
UPDATE public.cash_flow AS cf
SET transaction_date = l.transaction_date
FROM public.loans AS l
WHERE cf.reference_id IS NOT NULL
  AND cf.reference_id::text = l.id::text
  AND LOWER(COALESCE(cf.direction::text, '')) = 'out'
  AND LOWER(COALESCE(cf.category::text, '')) IN ('pencairan_pinjaman', 'pembiayaan_barang')
  AND cf.transaction_date IS DISTINCT FROM l.transaction_date;

-- Pass 2: Angsuran pinjaman yang reference_id-nya menunjuk langsung ke loan_repayments.id
UPDATE public.cash_flow AS cf
SET transaction_date = lr.transaction_date
FROM public.loan_repayments AS lr
WHERE cf.reference_id IS NOT NULL
  AND cf.reference_id::text = lr.id::text
  AND LOWER(COALESCE(cf.direction::text, '')) = 'in'
  AND LOWER(COALESCE(cf.category::text, '')) IN ('angsuran_pinjaman', 'angsuran_pembiayaan_barang')
  AND cf.transaction_date IS DISTINCT FROM lr.transaction_date;

-- Pass 3: Angsuran pinjaman yang reference_id-nya menunjuk ke loan_schedules.id (matriks / saldo awal)
UPDATE public.cash_flow AS cf
SET transaction_date = (
  make_date(EXTRACT(YEAR FROM ls.due_date)::INTEGER, EXTRACT(MONTH FROM ls.due_date)::INTEGER, 1)
  + INTERVAL '1 month - 1 day'
)::date
FROM public.loan_schedules AS ls
WHERE cf.reference_id IS NOT NULL
  AND cf.reference_id::text = ls.id::text
  AND LOWER(COALESCE(cf.direction::text, '')) = 'in'
  AND LOWER(COALESCE(cf.category::text, '')) IN ('angsuran_pinjaman', 'angsuran_pembiayaan_barang')
  AND ls.due_date IS NOT NULL
  AND cf.transaction_date IS DISTINCT FROM (
    make_date(EXTRACT(YEAR FROM ls.due_date)::INTEGER, EXTRACT(MONTH FROM ls.due_date)::INTEGER, 1)
    + INTERVAL '1 month - 1 day'
  )::date;

-- Pass 4: Fallback tautan nomor kwitansi pada description cash_flow -> loan_repayments.receipt_number
WITH loan_receipt_matches AS (
  SELECT
    cf.id AS cash_flow_id,
    MAX(lr.transaction_date) AS effective_date
  FROM public.cash_flow AS cf
  CROSS JOIN LATERAL (
    SELECT UPPER(
      (regexp_match(
        COALESCE(cf.description, ''),
        '(KW-MIGRASI/[A-Za-z0-9/-]+|KW-PINJ/[A-Za-z0-9/-]+|KW[0-9]{4}-[0-9]{4,}|KS[0-9]{4}-[0-9]{4,})',
        'i'
      ))[1]
    ) AS receipt_token
  ) AS tok
  JOIN public.loan_repayments AS lr
    ON UPPER(COALESCE(lr.receipt_number, '')) = tok.receipt_token
  WHERE tok.receipt_token IS NOT NULL
    AND LOWER(COALESCE(cf.direction::text, '')) = 'in'
    AND LOWER(COALESCE(cf.category::text, '')) IN ('angsuran_pinjaman', 'angsuran_pembiayaan_barang')
    AND NOT EXISTS (
      SELECT 1 FROM public.loan_repayments lr_id
      WHERE cf.reference_id IS NOT NULL AND cf.reference_id::text = lr_id.id::text
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.loan_schedules ls_id
      WHERE cf.reference_id IS NOT NULL AND cf.reference_id::text = ls_id.id::text
    )
  GROUP BY cf.id
)
UPDATE public.cash_flow AS cf
SET transaction_date = lrm.effective_date
FROM loan_receipt_matches AS lrm
WHERE cf.id = lrm.cash_flow_id
  AND lrm.effective_date IS NOT NULL
  AND cf.transaction_date IS DISTINCT FROM lrm.effective_date;

-- 6. Indeks performa filter berbasis transaction_date & periode angsuran
CREATE INDEX IF NOT EXISTS idx_loans_transaction_date
  ON public.loans (transaction_date);

CREATE INDEX IF NOT EXISTS idx_loan_repayments_transaction_date
  ON public.loan_repayments (transaction_date);

CREATE INDEX IF NOT EXISTS idx_loan_repayments_period_ym
  ON public.loan_repayments (period_year, period_month);

-- 7. Trigger otomatis untuk konsistensi transaction_date pada loans & loan_repayments
CREATE OR REPLACE FUNCTION public.sync_loan_effective_date()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.transaction_date IS NULL
     OR (
       TG_OP = 'UPDATE'
       AND NEW.disbursed_at IS DISTINCT FROM OLD.disbursed_at
       AND NEW.transaction_date IS NOT DISTINCT FROM OLD.transaction_date
     ) THEN
    NEW.transaction_date := COALESCE(
      NEW.disbursed_at::date,
      (NEW.created_at AT TIME ZONE 'Asia/Jakarta')::date,
      CURRENT_DATE
    );
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_loans_effective_date ON public.loans;
CREATE TRIGGER trg_loans_effective_date
  BEFORE INSERT OR UPDATE OF disbursed_at, transaction_date
  ON public.loans
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_loan_effective_date();

CREATE OR REPLACE FUNCTION public.sync_loan_repayment_effective_date()
RETURNS TRIGGER AS $$
DECLARE
  v_due_date DATE;
BEGIN
  IF UPPER(COALESCE(NEW.payment_method::text, '')) NOT IN ('POTONG_SIMPANAN_KLIRING', 'TOPUP_COMPENSATION') THEN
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

-- 8. Perbarui RPC approve_loan_atomic agar menyimpan transaction_date = p_start_date
CREATE OR REPLACE FUNCTION public.approve_loan_atomic(
    p_loan_id UUID,
    p_start_date DATE
) RETURNS JSONB AS $$
DECLARE
    v_loan RECORD;
    v_loan_type RECORD;
    v_i INTEGER;
    v_due_date DATE;
    v_target_amount NUMERIC;
    v_tenor INTEGER;
    v_principal NUMERIC;
    v_is_goods_markup BOOLEAN := FALSE;
    v_markup NUMERIC := 0;
    v_cost_price NUMERIC := 0;
    v_acc_principal NUMERIC := 0;
    v_acc_margin NUMERIC := 0;
    v_period_principal NUMERIC := 0;
    v_period_margin NUMERIC := 0;
    v_period_target NUMERIC := 0;
BEGIN
    IF p_loan_id IS NULL THEN
        RAISE EXCEPTION 'loanId tidak boleh kosong';
    END IF;
    IF p_start_date IS NULL THEN
        RAISE EXCEPTION 'startDate tidak boleh kosong';
    END IF;

    SELECT * INTO v_loan
    FROM public.loans
    WHERE id = p_loan_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Pinjaman dengan ID % tidak ditemukan', p_loan_id;
    END IF;

    IF v_loan.loan_type_id IS NOT NULL THEN
        SELECT id, code, name, financing_scheme INTO v_loan_type
        FROM public.loan_types
        WHERE id = v_loan.loan_type_id;
    END IF;

    v_tenor := GREATEST(1, COALESCE(NULLIF(v_loan.tenor, 0), NULLIF(v_loan.agreed_tenor_months, 0), 1));
    v_principal := COALESCE(NULLIF(v_loan.principal_amount, 0), v_loan.amount, 0);
    v_target_amount := COALESCE(
        NULLIF(v_loan.monthly_target, 0),
        NULLIF(v_loan.planned_installment_amount, 0),
        ROUND(v_principal / v_tenor)
    );

    v_is_goods_markup := (
        COALESCE(v_loan_type.financing_scheme, '') = 'GOODS_MARKUP'
        OR UPPER(COALESCE(v_loan_type.code, '')) = 'PEMBIAYAAN_BARANG'
        OR COALESCE(v_loan.markup_amount, 0) > 0
        OR NULLIF(TRIM(COALESCE(v_loan.item_description, '')), '') IS NOT NULL
    );

    v_markup := GREATEST(0, ROUND(COALESCE(v_loan.markup_amount, 0)));
    v_cost_price := GREATEST(
        0,
        ROUND(COALESCE(NULLIF(v_loan.cost_price, 0), GREATEST(0, v_principal - v_markup)))
    );

    UPDATE public.loans
    SET status = 'active'::public.loan_status,
        disbursed_at = p_start_date,
        transaction_date = p_start_date,
        sisa_pinjaman = v_principal,
        updated_at = NOW()
    WHERE id = p_loan_id;

    DELETE FROM public.loan_schedules
    WHERE loan_id = p_loan_id;

    FOR v_i IN 1..v_tenor LOOP
        v_due_date := (p_start_date + (v_i || ' month')::interval)::DATE;

        IF v_is_goods_markup THEN
            IF v_i < v_tenor THEN
                v_period_principal := ROUND(v_cost_price / v_tenor);
                v_period_margin := ROUND(v_markup / v_tenor);
                v_acc_principal := v_acc_principal + v_period_principal;
                v_acc_margin := v_acc_margin + v_period_margin;
            ELSE
                v_period_principal := GREATEST(0, v_cost_price - v_acc_principal);
                v_period_margin := GREATEST(0, v_markup - v_acc_margin);
            END IF;
            v_period_target := v_period_principal + v_period_margin;
        ELSE
            v_period_target := v_target_amount;
            v_period_principal := v_target_amount;
            v_period_margin := 0;
        END IF;

        INSERT INTO public.loan_schedules (
            loan_id,
            period_number,
            due_date,
            target_amount,
            principal_portion,
            margin_portion,
            paid_amount,
            status
        ) VALUES (
            p_loan_id,
            v_i,
            v_due_date,
            v_period_target,
            v_period_principal,
            v_period_margin,
            0,
            'unpaid'
        );
    END LOOP;

    INSERT INTO public.audit_logs (
        table_name,
        action,
        record_id,
        entity_name,
        entity_id,
        new_data,
        notes,
        created_at
    ) VALUES (
        'loans',
        'APPROVE',
        p_loan_id::TEXT,
        'loans',
        p_loan_id,
        jsonb_build_object(
            'id', v_loan.id,
            'status', 'active',
            'disbursed_at', p_start_date,
            'transaction_date', p_start_date,
            'sisa_pinjaman', v_principal,
            'tenor', v_tenor,
            'monthly_target', v_target_amount,
            'cost_price', v_cost_price,
            'markup_amount', v_markup
        ),
        'Pengajuan pinjaman disetujui dan diaktifkan (' || p_start_date::TEXT || ')',
        NOW()
    );

    RETURN jsonb_build_object(
        'success', true,
        'id', v_loan.id,
        'member_id', v_loan.member_id,
        'status', 'active',
        'disbursed_at', p_start_date,
        'transaction_date', p_start_date,
        'amount', v_principal,
        'tenor', v_tenor,
        'monthly_target', v_target_amount,
        'schedules_count', v_tenor
    );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- 9. Perbarui RPC record_loan_repayment_atomic agar membukukan period_year, period_month, dan transaction_date periode terbayar
CREATE OR REPLACE FUNCTION public.record_loan_repayment_atomic(
    p_loan_id UUID,
    p_amount_paid NUMERIC,
    p_payment_method TEXT DEFAULT 'CASH',
    p_schedule_id UUID DEFAULT NULL,
    p_notes TEXT DEFAULT NULL,
    p_receipt_number TEXT DEFAULT NULL
) RETURNS JSONB AS $$
DECLARE
    v_loan RECORD;
    v_schedule RECORD;
    v_payment_clean NUMERIC;
    v_current_paid NUMERIC;
    v_new_paid NUMERIC;
    v_target NUMERIC;
    v_is_fully_paid BOOLEAN;
    v_new_paid_total NUMERIC;
    v_new_sched_status TEXT;
    v_overpayment NUMERIC := 0;
    v_remaining_deduction NUMERIC := 0;
    v_future_sched RECORD;
    v_f_target NUMERIC := 0;
    v_f_paid NUMERIC := 0;
    v_f_remaining NUMERIC := 0;
    v_deduct NUMERIC := 0;
    v_updated_target NUMERIC := 0;
    v_upd_margin NUMERIC := 0;
    v_upd_principal NUMERIC := 0;
    v_last_active_period INTEGER := 0;
    v_acc_margin NUMERIC := 0;
    v_rebal_sched RECORD;
    v_repayment_id UUID;
    v_actual_receipt_number TEXT;
    v_principal NUMERIC;
    v_total_paid_all NUMERIC;
    v_sisa_pinjaman NUMERIC;
    v_is_all_paid BOOLEAN;
    v_new_loan_status TEXT;
    v_other_active_loans_count INTEGER;
    v_member_record RECORD;
    v_member_nrp TEXT;
    v_member_nama TEXT;
    v_member_segment TEXT := '';
    v_remaining_payment NUMERIC;
    v_shortfall NUMERIC;
    v_pay_chunk NUMERIC;
    v_sched_cursor RECORD;
    v_last_repayment_id UUID := NULL;
    v_last_receipt_number TEXT := NULL;
    v_margin_portion NUMERIC := 0;
    v_principal_portion NUMERIC := 0;
    v_cf_desc TEXT;
    v_fmt_pokok TEXT;
    v_fmt_margin TEXT;
    v_period_year INTEGER;
    v_period_month INTEGER;
    v_tx_date DATE;
BEGIN
    IF p_loan_id IS NULL THEN
        RAISE EXCEPTION 'loanId tidak boleh kosong';
    END IF;
    IF p_amount_paid IS NULL OR p_amount_paid <= 0 THEN
        RAISE EXCEPTION 'Jumlah pembayaran harus lebih besar dari 0';
    END IF;

    SELECT * INTO v_loan
    FROM public.loans
    WHERE id = p_loan_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Pinjaman dengan ID % tidak ditemukan', p_loan_id;
    END IF;

    v_payment_clean := ROUND(COALESCE(p_amount_paid, 0));
    v_principal := COALESCE(v_loan.principal_amount, v_loan.amount, 0);

    -- Ambil identitas anggota untuk deskripsi arus kas
    BEGIN
        SELECT NULLIF(TRIM(nrp), ''), NULLIF(TRIM(nama), '')
        INTO v_member_nrp, v_member_nama
        FROM public.anggota
        WHERE id = v_loan.member_id;

        IF v_member_nrp IS NOT NULL AND v_member_nama IS NOT NULL THEN
            v_member_segment := v_member_nrp || ' - ' || v_member_nama;
        ELSIF v_member_nama IS NOT NULL THEN
            v_member_segment := v_member_nama;
        ELSIF v_member_nrp IS NOT NULL THEN
            v_member_segment := v_member_nrp;
        END IF;
    EXCEPTION
        WHEN OTHERS THEN NULL;
    END;

    -- =========================================================================
    -- BRANCH A: Pembayaran khusus 1 baris jadwal tertentu (paySchedule)
    -- =========================================================================
    IF p_schedule_id IS NOT NULL THEN
        SELECT * INTO v_schedule
        FROM public.loan_schedules
        WHERE id = p_schedule_id AND loan_id = p_loan_id
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Jadwal angsuran tidak ditemukan untuk pinjaman ini';
        END IF;

        IF UPPER(COALESCE(p_payment_method, 'CASH')) NOT IN ('POTONG_SIMPANAN_KLIRING', 'TOPUP_COMPENSATION')
           AND v_schedule.due_date IS NOT NULL THEN
            v_period_year := EXTRACT(YEAR FROM v_schedule.due_date)::INTEGER;
            v_period_month := EXTRACT(MONTH FROM v_schedule.due_date)::INTEGER;
            v_tx_date := (make_date(v_period_year, v_period_month, 1) + INTERVAL '1 month - 1 day')::date;
        ELSE
            v_tx_date := (NOW() AT TIME ZONE 'Asia/Jakarta')::date;
            v_period_year := EXTRACT(YEAR FROM v_tx_date)::INTEGER;
            v_period_month := EXTRACT(MONTH FROM v_tx_date)::INTEGER;
        END IF;

        v_current_paid := ROUND(COALESCE(v_schedule.paid_amount, 0));
        v_new_paid := v_current_paid + v_payment_clean;
        v_target := ROUND(COALESCE(v_schedule.target_amount, 0));

        v_is_fully_paid := (v_new_paid >= v_target) OR (ABS(v_target - v_new_paid) <= 5);
        v_new_paid_total := CASE
            WHEN v_new_paid >= v_target THEN v_new_paid
            WHEN v_is_fully_paid THEN v_target
            ELSE v_new_paid
        END;
        v_new_sched_status := CASE
            WHEN v_is_fully_paid THEN 'paid'
            WHEN v_new_paid_total > 0 THEN 'partial'
            ELSE 'unpaid'
        END;

        -- Hitung pemisahan pokok & margin proporsional (termasuk saat pembayaran lebih)
        IF v_payment_clean > v_target + 5 AND COALESCE(v_loan.markup_amount, 0) > 0 AND v_principal > 0 THEN
            v_margin_portion := LEAST(v_payment_clean, ROUND((v_payment_clean * v_loan.markup_amount) / v_principal));
        ELSIF COALESCE(v_schedule.margin_portion, 0) > 0 AND v_target > 0 THEN
            IF v_is_fully_paid AND v_current_paid = 0 AND v_payment_clean <= v_target + 5 THEN
                v_margin_portion := LEAST(v_payment_clean, ROUND(v_schedule.margin_portion));
            ELSE
                v_margin_portion := LEAST(v_payment_clean, ROUND((v_payment_clean * v_schedule.margin_portion) / v_target));
            END IF;
        ELSIF COALESCE(v_loan.markup_amount, 0) > 0 AND v_principal > 0 THEN
            v_margin_portion := LEAST(v_payment_clean, ROUND((v_payment_clean * v_loan.markup_amount) / v_principal));
        ELSE
            v_margin_portion := 0;
        END IF;
        v_principal_portion := GREATEST(0, v_payment_clean - v_margin_portion);

        UPDATE public.loan_schedules
        SET paid_amount = v_new_paid_total,
            status = v_new_sched_status
        WHERE id = p_schedule_id;

        -- Jika terjadi pembayaran lebih, kurangkan ke sisa jadwal berikutnya dari belakang ke depan
        v_overpayment := GREATEST(0, v_new_paid_total - v_target);
        IF v_overpayment > 0 THEN
            v_remaining_deduction := v_overpayment;
            FOR v_future_sched IN
                SELECT * FROM public.loan_schedules
                WHERE loan_id = p_loan_id
                  AND period_number > v_schedule.period_number
                  AND status != 'paid'
                ORDER BY period_number DESC
                FOR UPDATE
            LOOP
                EXIT WHEN v_remaining_deduction <= 0;
                v_f_target := ROUND(COALESCE(v_future_sched.target_amount, 0));
                v_f_paid := ROUND(COALESCE(v_future_sched.paid_amount, 0));
                v_f_remaining := GREATEST(0, v_f_target - v_f_paid);
                CONTINUE WHEN v_f_remaining <= 0;

                v_deduct := LEAST(v_remaining_deduction, v_f_remaining);
                v_updated_target := GREATEST(0, v_f_target - v_deduct);
                v_remaining_deduction := v_remaining_deduction - v_deduct;

                IF COALESCE(v_loan.markup_amount, 0) > 0 AND v_principal > 0 THEN
                    v_upd_margin := LEAST(v_updated_target, ROUND((v_updated_target * v_loan.markup_amount) / v_principal));
                    v_upd_principal := GREATEST(0, v_updated_target - v_upd_margin);
                ELSIF COALESCE(v_future_sched.margin_portion, 0) > 0 AND v_f_target > 0 THEN
                    v_upd_margin := LEAST(v_updated_target, ROUND((v_updated_target * v_future_sched.margin_portion) / v_f_target));
                    v_upd_principal := GREATEST(0, v_updated_target - v_upd_margin);
                ELSE
                    v_upd_margin := 0;
                    v_upd_principal := v_updated_target;
                END IF;

                UPDATE public.loan_schedules
                SET target_amount = v_updated_target,
                    principal_portion = v_upd_principal,
                    margin_portion = v_upd_margin,
                    status = CASE
                        WHEN v_updated_target <= v_f_paid THEN 'paid'
                        WHEN v_f_paid > 0 THEN 'partial'
                        ELSE 'unpaid'
                    END
                WHERE id = v_future_sched.id;
            END LOOP;

            -- Sinkronkan porsi pokok & margin seluruh jadwal agar jumlah margin tetap 100% genap sama dengan markup_amount
            IF COALESCE(v_loan.markup_amount, 0) > 0 AND v_principal > 0 THEN
                SELECT COALESCE(MAX(period_number), 0)
                INTO v_last_active_period
                FROM public.loan_schedules
                WHERE loan_id = p_loan_id
                  AND GREATEST(ROUND(COALESCE(target_amount, 0)), ROUND(COALESCE(paid_amount, 0))) > 0;

                v_acc_margin := 0;
                FOR v_rebal_sched IN
                    SELECT id,
                           period_number,
                           GREATEST(ROUND(COALESCE(target_amount, 0)), ROUND(COALESCE(paid_amount, 0))) AS effective_amt
                    FROM public.loan_schedules
                    WHERE loan_id = p_loan_id
                    ORDER BY period_number ASC
                    FOR UPDATE
                LOOP
                    IF v_rebal_sched.effective_amt <= 0 OR v_last_active_period <= 0 THEN
                        v_upd_margin := 0;
                        v_upd_principal := 0;
                    ELSIF v_rebal_sched.period_number < v_last_active_period THEN
                        v_upd_margin := LEAST(
                            v_rebal_sched.effective_amt,
                            ROUND((v_rebal_sched.effective_amt * v_loan.markup_amount) / v_principal)
                        );
                        v_acc_margin := v_acc_margin + v_upd_margin;
                        v_upd_principal := GREATEST(0, v_rebal_sched.effective_amt - v_upd_margin);
                    ELSE
                        v_upd_margin := LEAST(
                            v_rebal_sched.effective_amt,
                            GREATEST(0, ROUND(v_loan.markup_amount) - v_acc_margin)
                        );
                        v_upd_principal := GREATEST(0, v_rebal_sched.effective_amt - v_upd_margin);
                    END IF;

                    UPDATE public.loan_schedules
                    SET principal_portion = v_upd_principal,
                        margin_portion = v_upd_margin
                    WHERE id = v_rebal_sched.id;
                END LOOP;
            END IF;
        END IF;

        INSERT INTO public.loan_repayments (
            loan_id,
            schedule_id,
            amount_paid,
            principal_portion,
            margin_portion,
            payment_method,
            notes,
            receipt_number,
            period_year,
            period_month,
            transaction_date
        ) VALUES (
            p_loan_id,
            p_schedule_id,
            v_payment_clean,
            v_principal_portion,
            v_margin_portion,
            COALESCE(p_payment_method, 'CASH'),
            COALESCE(p_notes, 'Pelunasan parsial jadwal periode terkait'),
            NULLIF(TRIM(COALESCE(p_receipt_number, '')), ''),
            v_period_year,
            v_period_month,
            v_tx_date
        ) RETURNING id, receipt_number INTO v_repayment_id, v_actual_receipt_number;

        BEGIN
            IF v_margin_portion > 0 THEN
                v_fmt_pokok := REPLACE(TRIM(TO_CHAR(v_principal_portion, '999,999,999,999')), ',', '.');
                v_fmt_margin := REPLACE(TRIM(TO_CHAR(v_margin_portion, '999,999,999,999')), ',', '.');
                v_cf_desc := 'Angsuran Pembiayaan Barang (' || COALESCE(NULLIF(TRIM(v_loan.item_description), ''), v_loan.loan_number, 'Barang') || ') Bln ke-' || COALESCE(v_schedule.period_number::TEXT, '-')
                    || CASE WHEN v_member_segment <> '' THEN ' — ' || v_member_segment ELSE '' END
                    || ' | Pokok: Rp ' || v_fmt_pokok || ' | Margin: Rp ' || v_fmt_margin;
            ELSE
                v_cf_desc := 'Angsuran Pinjaman (' || COALESCE(v_loan.loan_number, p_loan_id::TEXT) || ') Bln ke-' || COALESCE(v_schedule.period_number::TEXT, '-')
                    || CASE WHEN v_member_segment <> '' THEN ' — ' || v_member_segment ELSE '' END;
            END IF;

            INSERT INTO public.cash_flow (
                direction,
                amount,
                category,
                reference_id,
                description,
                transaction_date
            ) VALUES (
                'in',
                v_payment_clean,
                'angsuran_pinjaman',
                v_repayment_id,
                v_cf_desc,
                v_tx_date
            );
        EXCEPTION
            WHEN OTHERS THEN NULL;
        END;

    -- =========================================================================
    -- BRANCH B: Pembayaran FIFO across schedules (makePayment)
    -- =========================================================================
    ELSE
        v_remaining_payment := v_payment_clean;

        FOR v_sched_cursor IN
            SELECT * FROM public.loan_schedules
            WHERE loan_id = p_loan_id AND status IN ('unpaid', 'partial')
            ORDER BY period_number ASC
            FOR UPDATE
        LOOP
            EXIT WHEN v_remaining_payment <= 0;

            v_target := ROUND(COALESCE(v_sched_cursor.target_amount, 0));
            v_current_paid := ROUND(COALESCE(v_sched_cursor.paid_amount, 0));
            v_shortfall := GREATEST(0, v_target - v_current_paid);
            v_pay_chunk := LEAST(v_remaining_payment, v_shortfall);

            IF v_pay_chunk > 0 THEN
                IF UPPER(COALESCE(p_payment_method, 'CASH')) NOT IN ('POTONG_SIMPANAN_KLIRING', 'TOPUP_COMPENSATION')
                   AND v_sched_cursor.due_date IS NOT NULL THEN
                    v_period_year := EXTRACT(YEAR FROM v_sched_cursor.due_date)::INTEGER;
                    v_period_month := EXTRACT(MONTH FROM v_sched_cursor.due_date)::INTEGER;
                    v_tx_date := (make_date(v_period_year, v_period_month, 1) + INTERVAL '1 month - 1 day')::date;
                ELSE
                    v_tx_date := (NOW() AT TIME ZONE 'Asia/Jakarta')::date;
                    v_period_year := EXTRACT(YEAR FROM v_tx_date)::INTEGER;
                    v_period_month := EXTRACT(MONTH FROM v_tx_date)::INTEGER;
                END IF;

                v_new_paid := v_current_paid + v_pay_chunk;
                v_is_fully_paid := (v_new_paid >= v_target) OR (ABS(v_target - v_new_paid) <= 5);
                v_new_paid_total := CASE WHEN v_is_fully_paid THEN v_target ELSE v_new_paid END;
                v_new_sched_status := CASE
                    WHEN v_is_fully_paid THEN 'paid'
                    WHEN v_new_paid_total > 0 THEN 'partial'
                    ELSE 'unpaid'
                END;

                IF COALESCE(v_sched_cursor.margin_portion, 0) > 0 AND v_target > 0 THEN
                    IF v_is_fully_paid AND v_current_paid = 0 THEN
                        v_margin_portion := LEAST(v_pay_chunk, ROUND(v_sched_cursor.margin_portion));
                    ELSE
                        v_margin_portion := LEAST(v_pay_chunk, ROUND((v_pay_chunk * v_sched_cursor.margin_portion) / v_target));
                    END IF;
                ELSIF COALESCE(v_loan.markup_amount, 0) > 0 AND v_principal > 0 THEN
                    v_margin_portion := LEAST(v_pay_chunk, ROUND((v_pay_chunk * v_loan.markup_amount) / v_principal));
                ELSE
                    v_margin_portion := 0;
                END IF;
                v_principal_portion := GREATEST(0, v_pay_chunk - v_margin_portion);

                UPDATE public.loan_schedules
                SET paid_amount = v_new_paid_total,
                    status = v_new_sched_status
                WHERE id = v_sched_cursor.id;

                INSERT INTO public.loan_repayments (
                    loan_id,
                    schedule_id,
                    amount_paid,
                    principal_portion,
                    margin_portion,
                    payment_method,
                    notes,
                    receipt_number,
                    period_year,
                    period_month,
                    transaction_date
                ) VALUES (
                    p_loan_id,
                    v_sched_cursor.id,
                    v_pay_chunk,
                    v_principal_portion,
                    v_margin_portion,
                    COALESCE(p_payment_method, 'CASH'),
                    COALESCE(p_notes, 'Pembayaran angsuran pinjaman (FIFO)'),
                    NULLIF(TRIM(COALESCE(p_receipt_number, '')), ''),
                    v_period_year,
                    v_period_month,
                    v_tx_date
                ) RETURNING id, receipt_number INTO v_last_repayment_id, v_last_receipt_number;

                BEGIN
                    IF v_margin_portion > 0 THEN
                        v_fmt_pokok := REPLACE(TRIM(TO_CHAR(v_principal_portion, '999,999,999,999')), ',', '.');
                        v_fmt_margin := REPLACE(TRIM(TO_CHAR(v_margin_portion, '999,999,999,999')), ',', '.');
                        v_cf_desc := 'Angsuran Pembiayaan Barang (' || COALESCE(NULLIF(TRIM(v_loan.item_description), ''), v_loan.loan_number, 'Barang') || ') Bln ke-' || COALESCE(v_sched_cursor.period_number::TEXT, '-')
                            || CASE WHEN v_member_segment <> '' THEN ' — ' || v_member_segment ELSE '' END
                            || ' | Pokok: Rp ' || v_fmt_pokok || ' | Margin: Rp ' || v_fmt_margin;
                    ELSE
                        v_cf_desc := 'Angsuran Pinjaman (' || COALESCE(v_loan.loan_number, p_loan_id::TEXT) || ') Bln ke-' || COALESCE(v_sched_cursor.period_number::TEXT, '-')
                            || CASE WHEN v_member_segment <> '' THEN ' — ' || v_member_segment ELSE '' END;
                    END IF;

                    INSERT INTO public.cash_flow (
                        direction,
                        amount,
                        category,
                        reference_id,
                        description,
                        transaction_date
                    ) VALUES (
                        'in',
                        v_pay_chunk,
                        'angsuran_pinjaman',
                        v_last_repayment_id,
                        v_cf_desc,
                        v_tx_date
                    );
                EXCEPTION
                    WHEN OTHERS THEN NULL;
                END;

                v_remaining_payment := v_remaining_payment - v_pay_chunk;
            END IF;
        END LOOP;

        v_repayment_id := v_last_repayment_id;
        v_actual_receipt_number := v_last_receipt_number;
    END IF;

    -- =========================================================================
    -- REKALKULASI TOTAL PINJAMAN INDUK (ACID)
    -- =========================================================================
    SELECT COALESCE(SUM(paid_amount), 0) INTO v_total_paid_all
    FROM public.loan_schedules
    WHERE loan_id = p_loan_id;

    v_sisa_pinjaman := GREATEST(0, v_principal - v_total_paid_all);

    SELECT NOT EXISTS (
        SELECT 1 FROM public.loan_schedules
        WHERE loan_id = p_loan_id
          AND status != 'paid'
          AND ABS(ROUND(target_amount) - ROUND(paid_amount)) > 5
    ) INTO v_is_all_paid;

    v_is_all_paid := (v_sisa_pinjaman <= 0) OR v_is_all_paid;
    v_new_loan_status := CASE WHEN v_is_all_paid THEN 'paid_off' ELSE 'active' END;

    UPDATE public.loans
    SET status = v_new_loan_status::public.loan_status,
        sisa_pinjaman = v_sisa_pinjaman,
        updated_at = NOW()
    WHERE id = p_loan_id;

    -- =========================================================================
    -- AUTO-DETECTION: MEMBER RESIGNATION STATUS CLEARANCE
    -- =========================================================================
    IF v_is_all_paid AND v_loan.member_id IS NOT NULL THEN
        SELECT COUNT(*) INTO v_other_active_loans_count
        FROM public.loans
        WHERE member_id = v_loan.member_id
          AND id != p_loan_id
          AND status IN ('approved', 'active');

        IF v_other_active_loans_count = 0 THEN
            SELECT * INTO v_member_record
            FROM public.anggota
            WHERE id = v_loan.member_id;

            IF FOUND AND v_member_record.membership_status = 'PENDING_RESIGNED' THEN
                UPDATE public.anggota
                SET membership_status = 'READY_TO_RESIGN'
                WHERE id = v_loan.member_id;
            END IF;
        END IF;
    END IF;

    RETURN jsonb_build_object(
        'success', true,
        'newStatus', v_new_sched_status,
        'newPaidTotal', v_new_paid_total,
        'sisaPinjaman', v_sisa_pinjaman,
        'isAllPaid', v_is_all_paid,
        'excess_amount', COALESCE(v_remaining_payment, 0),
        'repayment_id', v_repayment_id,
        'receipt_number', v_actual_receipt_number
    );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

GRANT EXECUTE ON FUNCTION public.approve_loan_atomic(UUID, DATE) TO authenticated, anon, service_role;
GRANT EXECUTE ON FUNCTION public.record_loan_repayment_atomic(UUID, NUMERIC, TEXT, UUID, TEXT, TEXT) TO authenticated, anon, service_role;

NOTIFY pgrst, 'reload schema';
