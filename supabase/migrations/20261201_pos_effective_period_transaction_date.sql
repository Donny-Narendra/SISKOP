-- Migration: 20261201_pos_effective_period_transaction_date.sql
-- Description: Menyelaraskan pembukuan mutasi Penjualan Kasir POS (sales), Pelunasan Bon Toko
--              (store_credit_schedules & store_credit_payments), Potong Simpanan Belanja
--              (deposit_transactions), Arus Kas (cash_flow), serta RPC atomik POS agar menggunakan
--              tanggal efektif periode pembukuan (transaction_date DATE, period_year, period_month),
--              terpisah dari waktu input aktual (created_at).

-- ============================================================================
-- 1. Kolom, Backfill, Indeks, & Trigger pada public.sales
-- ============================================================================
ALTER TABLE public.sales
  ADD COLUMN IF NOT EXISTS transaction_date DATE,
  ADD COLUMN IF NOT EXISTS period_year INTEGER,
  ADD COLUMN IF NOT EXISTS period_month INTEGER;

UPDATE public.sales
SET transaction_date = COALESCE(transaction_date, (created_at AT TIME ZONE 'Asia/Jakarta')::date, CURRENT_DATE)
WHERE transaction_date IS NULL;

UPDATE public.sales
SET
  period_year = COALESCE(period_year, EXTRACT(YEAR FROM transaction_date)::INTEGER),
  period_month = COALESCE(period_month, EXTRACT(MONTH FROM transaction_date)::INTEGER)
WHERE period_year IS NULL OR period_month IS NULL;

ALTER TABLE public.sales
  ALTER COLUMN transaction_date SET DEFAULT CURRENT_DATE,
  ALTER COLUMN transaction_date SET NOT NULL;

CREATE INDEX IF NOT EXISTS idx_sales_transaction_date
  ON public.sales (transaction_date);

CREATE INDEX IF NOT EXISTS idx_sales_period_ym
  ON public.sales (period_year, period_month);

CREATE OR REPLACE FUNCTION public.sync_sales_effective_period_date()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.transaction_date IS NULL THEN
    NEW.transaction_date := COALESCE(
      (NEW.created_at AT TIME ZONE 'Asia/Jakarta')::date,
      CURRENT_DATE
    );
  END IF;

  NEW.period_year := EXTRACT(YEAR FROM NEW.transaction_date)::INTEGER;
  NEW.period_month := EXTRACT(MONTH FROM NEW.transaction_date)::INTEGER;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_sales_effective_period_date ON public.sales;
CREATE TRIGGER trg_sales_effective_period_date
  BEFORE INSERT OR UPDATE OF transaction_date, period_year, period_month
  ON public.sales
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_sales_effective_period_date();

-- ============================================================================
-- 2. Kolom, Backfill, Indeks, & Trigger pada store_credit_schedules & store_credit_payments
-- ============================================================================
DO $$
BEGIN
  IF to_regclass('public.store_credit_schedules') IS NOT NULL THEN
    ALTER TABLE public.store_credit_schedules
      ADD COLUMN IF NOT EXISTS transaction_date DATE,
      ADD COLUMN IF NOT EXISTS period_year INTEGER,
      ADD COLUMN IF NOT EXISTS period_month INTEGER;

    UPDATE public.store_credit_schedules
    SET
      period_year = COALESCE(
        period_year,
        due_year,
        CASE WHEN due_date IS NOT NULL THEN EXTRACT(YEAR FROM due_date)::INTEGER ELSE NULL END
      ),
      period_month = COALESCE(
        period_month,
        due_month,
        CASE WHEN due_date IS NOT NULL THEN EXTRACT(MONTH FROM due_date)::INTEGER ELSE NULL END
      )
    WHERE period_year IS NULL OR period_month IS NULL;

    UPDATE public.store_credit_schedules
    SET transaction_date = (make_date(period_year, period_month, 1) + INTERVAL '1 month - 1 day')::date
    WHERE (LOWER(COALESCE(status, '')) IN ('paid', 'partial') OR COALESCE(paid_amount, 0) > 0)
      AND period_year BETWEEN 1900 AND 2100
      AND period_month BETWEEN 1 AND 12
      AND transaction_date IS DISTINCT FROM (make_date(period_year, period_month, 1) + INTERVAL '1 month - 1 day')::date;

    CREATE INDEX IF NOT EXISTS idx_sc_schedules_tx_date
      ON public.store_credit_schedules (transaction_date);
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.sync_sc_schedule_effective_period_date()
RETURNS TRIGGER AS $$
BEGIN
  NEW.period_year := COALESCE(
    NEW.period_year,
    NEW.due_year,
    CASE WHEN NEW.due_date IS NOT NULL THEN EXTRACT(YEAR FROM NEW.due_date)::INTEGER ELSE NULL END
  );
  NEW.period_month := COALESCE(
    NEW.period_month,
    NEW.due_month,
    CASE WHEN NEW.due_date IS NOT NULL THEN EXTRACT(MONTH FROM NEW.due_date)::INTEGER ELSE NULL END
  );

  IF (LOWER(COALESCE(NEW.status, '')) IN ('paid', 'partial') OR COALESCE(NEW.paid_amount, 0) > 0)
     AND NEW.period_year BETWEEN 1900 AND 2100
     AND NEW.period_month BETWEEN 1 AND 12 THEN
    NEW.transaction_date := (make_date(NEW.period_year, NEW.period_month, 1) + INTERVAL '1 month - 1 day')::date;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DO $$
BEGIN
  IF to_regclass('public.store_credit_schedules') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS trg_sc_schedules_effective_period_date ON public.store_credit_schedules;
    CREATE TRIGGER trg_sc_schedules_effective_period_date
      BEFORE INSERT OR UPDATE OF status, paid_amount, due_year, due_month, due_date, period_year, period_month, transaction_date
      ON public.store_credit_schedules
      FOR EACH ROW
      EXECUTE FUNCTION public.sync_sc_schedule_effective_period_date();
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('public.store_credit_payments') IS NOT NULL THEN
    ALTER TABLE public.store_credit_payments
      ADD COLUMN IF NOT EXISTS transaction_date DATE,
      ADD COLUMN IF NOT EXISTS period_year INTEGER,
      ADD COLUMN IF NOT EXISTS period_month INTEGER;

    -- Pass 1: Tautkan ke store_credit_schedules melalui receipt_number non-kosong
    IF to_regclass('public.store_credit_schedules') IS NOT NULL THEN
      WITH matched_schedules AS (
        SELECT DISTINCT ON (scp.id)
          scp.id AS payment_id,
          COALESCE(scs.period_year, scs.due_year) AS eff_year,
          COALESCE(scs.period_month, scs.due_month) AS eff_month
        FROM public.store_credit_payments AS scp
        JOIN public.store_credit_schedules AS scs
          ON NULLIF(TRIM(COALESCE(scp.receipt_number, '')), '') IS NOT NULL
         AND UPPER(TRIM(scp.receipt_number)) = UPPER(TRIM(scs.receipt_number))
        WHERE COALESCE(scs.period_year, scs.due_year) BETWEEN 1900 AND 2100
          AND COALESCE(scs.period_month, scs.due_month) BETWEEN 1 AND 12
        ORDER BY scp.id, scs.period_number ASC
      )
      UPDATE public.store_credit_payments AS scp
      SET
        period_year = ms.eff_year,
        period_month = ms.eff_month,
        transaction_date = (make_date(ms.eff_year, ms.eff_month, 1) + INTERVAL '1 month - 1 day')::date
      FROM matched_schedules AS ms
      WHERE scp.id = ms.payment_id
        AND (
          scp.transaction_date IS DISTINCT FROM (make_date(ms.eff_year, ms.eff_month, 1) + INTERVAL '1 month - 1 day')::date
          OR scp.period_year IS DISTINCT FROM ms.eff_year
          OR scp.period_month IS DISTINCT FROM ms.eff_month
        );
    END IF;

    -- Pass 2: Untuk baris yang sudah memiliki period_year & period_month valid tapi transaction_date masih NULL
    UPDATE public.store_credit_payments
    SET transaction_date = (make_date(period_year, period_month, 1) + INTERVAL '1 month - 1 day')::date
    WHERE period_year BETWEEN 1900 AND 2100
      AND period_month BETWEEN 1 AND 12
      AND transaction_date IS NULL;

    -- Pass 3: Fallback ke payment_date / created_at dan turunkan period_year & period_month
    UPDATE public.store_credit_payments
    SET transaction_date = COALESCE(
      payment_date::date,
      (created_at AT TIME ZONE 'Asia/Jakarta')::date,
      CURRENT_DATE
    )
    WHERE transaction_date IS NULL;

    UPDATE public.store_credit_payments
    SET
      period_year = COALESCE(period_year, EXTRACT(YEAR FROM transaction_date)::INTEGER),
      period_month = COALESCE(period_month, EXTRACT(MONTH FROM transaction_date)::INTEGER)
    WHERE period_year IS NULL OR period_month IS NULL;

    ALTER TABLE public.store_credit_payments
      ALTER COLUMN transaction_date SET DEFAULT CURRENT_DATE,
      ALTER COLUMN transaction_date SET NOT NULL;

    CREATE INDEX IF NOT EXISTS idx_store_credit_payments_tx_date
      ON public.store_credit_payments (transaction_date);

    CREATE INDEX IF NOT EXISTS idx_store_credit_payments_period_ym
      ON public.store_credit_payments (period_year, period_month);
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.sync_store_credit_payment_effective_date()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.transaction_date IS NULL THEN
    IF NEW.period_year BETWEEN 1900 AND 2100
       AND NEW.period_month BETWEEN 1 AND 12 THEN
      NEW.transaction_date := (make_date(NEW.period_year, NEW.period_month, 1) + INTERVAL '1 month - 1 day')::date;
    ELSE
      NEW.transaction_date := COALESCE(
        NEW.payment_date::date,
        (NEW.created_at AT TIME ZONE 'Asia/Jakarta')::date,
        CURRENT_DATE
      );
    END IF;
  END IF;

  IF NEW.period_year IS NULL
     OR NEW.period_month IS NULL
     OR (TG_OP = 'UPDATE' AND NEW.transaction_date IS DISTINCT FROM OLD.transaction_date) THEN
    NEW.period_year := EXTRACT(YEAR FROM NEW.transaction_date)::INTEGER;
    NEW.period_month := EXTRACT(MONTH FROM NEW.transaction_date)::INTEGER;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DO $$
BEGIN
  IF to_regclass('public.store_credit_payments') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS trg_store_credit_payments_effective_date ON public.store_credit_payments;
    CREATE TRIGGER trg_store_credit_payments_effective_date
      BEFORE INSERT OR UPDATE OF payment_date, period_year, period_month, transaction_date
      ON public.store_credit_payments
      FOR EACH ROW
      EXECUTE FUNCTION public.sync_store_credit_payment_effective_date();
  END IF;
END $$;

-- ============================================================================
-- 3. Selaraskan public.cash_flow.transaction_date & public.deposit_transactions
-- ============================================================================
ALTER TABLE public.cash_flow
  ADD COLUMN IF NOT EXISTS transaction_date DATE;

-- Pass 1: Penjualan POS Tunai -> samakan cash_flow.transaction_date dengan sales.transaction_date
UPDATE public.cash_flow AS cf
SET transaction_date = s.transaction_date
FROM public.sales AS s
WHERE cf.reference_id IS NOT NULL
  AND cf.reference_id::text = s.id::text
  AND UPPER(REPLACE(TRIM(COALESCE(cf.category, '')), ' ', '_')) IN ('PENJUALAN_TUNAI', 'PENJUALAN_POS')
  AND cf.transaction_date IS DISTINCT FROM s.transaction_date;

-- Pass 2: Pelunasan Bon Toko -> samakan cash_flow.transaction_date dengan store_credit_payments.transaction_date
DO $$
BEGIN
  IF to_regclass('public.store_credit_payments') IS NOT NULL THEN
    UPDATE public.cash_flow AS cf
    SET transaction_date = scp.transaction_date
    FROM public.store_credit_payments AS scp
    WHERE cf.reference_id IS NOT NULL
      AND cf.reference_id::text = scp.id::text
      AND UPPER(REPLACE(TRIM(COALESCE(cf.category, '')), ' ', '_')) IN ('PELUNASAN_BON_TOKO', 'PELUNASAN_BON')
      AND cf.transaction_date IS DISTINCT FROM scp.transaction_date;
  END IF;
END $$;

-- Pass 3: Potong Simpanan Belanja POS -> selaraskan deposit_transactions (transaction_date, for_year, for_month)
UPDATE public.deposit_transactions AS dt
SET
  transaction_date = s.transaction_date,
  for_year = COALESCE(dt.for_year, s.period_year),
  for_month = COALESCE(dt.for_month, s.period_month)
FROM public.sales AS s
WHERE dt.transaction_type = 'withdrawal'
  AND dt.payment_method = 'potong_simpanan_belanja'
  AND dt.reference_no IS NOT NULL
  AND dt.reference_no = s.sale_number
  AND (
    dt.transaction_date IS DISTINCT FROM s.transaction_date
    OR dt.for_year IS NULL
    OR dt.for_month IS NULL
  );

-- ============================================================================
-- 4. Perbarui RPC Atomik POS Checkout & Potong Simpanan Belanja (p_transaction_date)
-- ============================================================================
DROP FUNCTION IF EXISTS public.process_pos_checkout(
  TEXT, UUID, UUID, TEXT, NUMERIC, NUMERIC, NUMERIC, TEXT, NUMERIC, NUMERIC, NUMERIC, JSONB
);

CREATE OR REPLACE FUNCTION public.process_pos_checkout(
    p_sale_number TEXT,
    p_member_id UUID DEFAULT NULL,
    p_cashier_id UUID DEFAULT NULL,
    p_shift_id TEXT DEFAULT NULL,
    p_subtotal NUMERIC DEFAULT 0,
    p_discount NUMERIC DEFAULT 0,
    p_total_amount NUMERIC DEFAULT 0,
    p_payment_scheme TEXT DEFAULT 'cash',
    p_paid_cash NUMERIC DEFAULT 0,
    p_paid_deposit NUMERIC DEFAULT 0,
    p_paid_credit NUMERIC DEFAULT 0,
    p_items JSONB DEFAULT '[]'::JSONB,
    p_transaction_date DATE DEFAULT NULL
) RETURNS JSONB AS $$
DECLARE
    v_now TIMESTAMPTZ := TIMEZONE('utc'::text, NOW());
    v_tx_date DATE;
    v_period_year INTEGER;
    v_period_month INTEGER;
    v_sale_id UUID;
    v_shift_uuid UUID := NULL;
    v_cashier_uuid UUID := NULL;
    v_created_by_uuid UUID := NULL;
    v_item JSONB;
    v_product_id UUID;
    v_product_name TEXT;
    v_qty INTEGER;
    v_unit_price NUMERIC;
    v_subtotal NUMERIC;
    v_product_stock INTEGER;
    v_non_cash NUMERIC;
    v_cash_portion NUMERIC;
    v_effective_paid_cash NUMERIC;
    v_deposit_account_id UUID;
    v_current_deposit_balance NUMERIC := 0;
    v_subtotal_is_generated TEXT;
    v_member_nrp TEXT;
    v_member_nama TEXT;
    v_buyer_info TEXT := 'Pelanggan Umum';
    v_formatted_cash TEXT;
    v_cf_description TEXT;
BEGIN
    v_tx_date := COALESCE(p_transaction_date, (v_now AT TIME ZONE 'Asia/Jakarta')::date, CURRENT_DATE);
    v_period_year := EXTRACT(YEAR FROM v_tx_date)::INTEGER;
    v_period_month := EXTRACT(MONTH FROM v_tx_date)::INTEGER;

    -- A. Validasi Kelengkapan dan Integritas Input
    IF p_items IS NULL OR jsonb_array_length(p_items) = 0 THEN
        RAISE EXCEPTION 'Daftar item belanja kosong.';
    END IF;

    IF p_total_amount < 0 THEN
        RAISE EXCEPTION 'Total belanja tidak valid: %', p_total_amount;
    END IF;

    -- Validasi Kebijakan Kasir: Non-Anggota Hanya Boleh Tunai Murni
    IF p_member_id IS NULL AND (COALESCE(p_paid_deposit, 0) > 0 OR COALESCE(p_paid_credit, 0) > 0) THEN
        RAISE EXCEPTION 'Non-anggota hanya diperbolehkan menggunakan metode pembayaran tunai.';
    END IF;

    -- Parsing & validasi aman Shift ID (cegah FK error jika shift hanya ada di local fallback)
    IF p_shift_id IS NOT NULL AND trim(p_shift_id) <> '' THEN
        BEGIN
            v_shift_uuid := p_shift_id::uuid;
            IF NOT EXISTS (SELECT 1 FROM public.cashier_shifts WHERE id = v_shift_uuid) THEN
                v_shift_uuid := NULL;
            END IF;
        EXCEPTION WHEN OTHERS THEN
            v_shift_uuid := NULL;
        END;
    END IF;

    -- Validasi aman Cashier ID terhadap public.pengelola(id)
    IF p_cashier_id IS NOT NULL THEN
        IF EXISTS (SELECT 1 FROM public.pengelola WHERE id = p_cashier_id) THEN
            v_cashier_uuid := p_cashier_id;
        END IF;
    END IF;

    -- Validasi aman created_by terhadap auth.users(id)
    v_created_by_uuid := COALESCE(p_cashier_id, auth.uid());
    IF v_created_by_uuid IS NOT NULL THEN
        IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = v_created_by_uuid) THEN
            v_created_by_uuid := NULL;
        END IF;
    END IF;

    -- B. Hitung Porsi Kas Efektif (mengakomodasi kembalian kasir)
    v_non_cash := COALESCE(p_paid_deposit, 0) + COALESCE(p_paid_credit, 0);
    v_cash_portion := GREATEST(0, p_total_amount - v_non_cash);
    v_effective_paid_cash := COALESCE(p_paid_cash, 0);

    IF p_payment_scheme = 'cash' OR (v_effective_paid_cash >= v_cash_portion AND v_cash_portion > 0) THEN
        v_effective_paid_cash := v_cash_portion;
    END IF;

    -- C. Validasi Ketersediaan Stok Fisik & Kunci Baris Produk (Concurrency Guard)
    FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
    LOOP
        v_product_id := (v_item->>'product_id')::uuid;
        v_qty := GREATEST(1, COALESCE((v_item->>'quantity')::integer, (v_item->>'qty')::integer, 1));

        SELECT name, stock INTO v_product_name, v_product_stock
        FROM public.products
        WHERE id = v_product_id
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Produk dengan ID "%" tidak ditemukan dalam katalog.', v_product_id;
        END IF;

        IF v_product_stock < v_qty THEN
            RAISE EXCEPTION 'Stok produk "%" tidak mencukupi (Tersedia: %, Dibutuhkan: %).', v_product_name, v_product_stock, v_qty;
        END IF;
    END LOOP;

    -- D. Validasi & Verifikasi Saldo Simpanan Belanja (jika menggunakan deposit)
    IF COALESCE(p_paid_deposit, 0) > 0 THEN
        SELECT md.id INTO v_deposit_account_id
        FROM public.member_deposits md
        JOIN public.deposit_types dt ON dt.id = md.deposit_type_id
        WHERE md.member_id = p_member_id
          AND (dt.code = 'BELANJA' OR dt.code = 'SB' OR dt.name ILIKE '%belanja%')
          AND COALESCE(md.is_terminated, false) = false
        LIMIT 1;

        IF v_deposit_account_id IS NULL THEN
            RAISE EXCEPTION 'Anggota tidak memiliki rekening Simpanan Belanja aktif.';
        END IF;

        SELECT COALESCE(
            SUM(
                CASE
                    WHEN transaction_type = 'deposit' THEN amount
                    WHEN transaction_type = 'withdrawal' THEN -amount
                    ELSE 0
                END
            ), 0
        ) INTO v_current_deposit_balance
        FROM public.deposit_transactions
        WHERE member_deposit_id = v_deposit_account_id;

        IF v_current_deposit_balance < p_paid_deposit THEN
            RAISE EXCEPTION 'Saldo Simpanan Belanja tidak mencukupi (Saldo: Rp %, Dibutuhkan: Rp %).',
                to_char(v_current_deposit_balance, 'FM999,999,999'),
                to_char(p_paid_deposit, 'FM999,999,999');
        END IF;
    END IF;

    -- E. Insert Header Penjualan (public.sales) dengan transaction_date, period_year, period_month
    INSERT INTO public.sales (
        sale_number,
        member_id,
        cashier_id,
        shift_id,
        subtotal,
        discount,
        total_amount,
        paid_amount,
        paid_cash,
        paid_deposit,
        paid_credit,
        payment_scheme,
        sale_status,
        transaction_date,
        period_year,
        period_month,
        created_at
    ) VALUES (
        p_sale_number,
        p_member_id,
        v_cashier_uuid,
        v_shift_uuid,
        COALESCE(p_subtotal, p_total_amount),
        COALESCE(p_discount, 0),
        p_total_amount,
        p_total_amount,
        v_effective_paid_cash,
        COALESCE(p_paid_deposit, 0),
        COALESCE(p_paid_credit, 0),
        (CASE
            WHEN p_payment_scheme IN ('cash', 'split', 'store_credit') THEN p_payment_scheme
            ELSE 'cash'
         END)::public.payment_scheme,
        'completed'::public.sale_status,
        v_tx_date,
        v_period_year,
        v_period_month,
        v_now
    ) RETURNING id INTO v_sale_id;

    SELECT COALESCE(is_generated, 'NEVER') INTO v_subtotal_is_generated
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'sale_items' AND column_name = 'subtotal';

    -- F. Insert Rincian Item Belanja & Potong Stok Produk
    FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
    LOOP
        v_product_id := (v_item->>'product_id')::uuid;
        v_qty := GREATEST(1, COALESCE((v_item->>'quantity')::integer, (v_item->>'qty')::integer, 1));
        v_unit_price := COALESCE((v_item->>'unit_price')::numeric, (v_item->>'price')::numeric, 0);
        v_subtotal := COALESCE((v_item->>'subtotal')::numeric, (v_qty * v_unit_price));
        v_product_name := COALESCE(v_item->>'product_name', 'Item');

        IF v_subtotal_is_generated = 'ALWAYS' THEN
            INSERT INTO public.sale_items (
                sale_id,
                product_id,
                product_name,
                qty,
                quantity,
                price,
                unit_price,
                created_at
            ) VALUES (
                v_sale_id,
                v_product_id,
                v_product_name,
                v_qty,
                v_qty,
                v_unit_price,
                v_unit_price,
                v_now
            );
        ELSE
            INSERT INTO public.sale_items (
                sale_id,
                product_id,
                product_name,
                qty,
                quantity,
                price,
                unit_price,
                subtotal,
                created_at
            ) VALUES (
                v_sale_id,
                v_product_id,
                v_product_name,
                v_qty,
                v_qty,
                v_unit_price,
                v_unit_price,
                v_subtotal,
                v_now
            );
        END IF;

        UPDATE public.products
        SET stock = stock - v_qty,
            updated_at = v_now
        WHERE id = v_product_id;
    END LOOP;

    -- G. Eksekusi Pemotongan Simpanan Belanja (menggunakan transaction_date, for_year, for_month)
    IF COALESCE(p_paid_deposit, 0) > 0 AND v_deposit_account_id IS NOT NULL THEN
        INSERT INTO public.deposit_transactions (
            member_deposit_id,
            transaction_date,
            for_year,
            for_month,
            transaction_type,
            amount,
            description,
            reference_no,
            payment_method,
            notes,
            created_by,
            created_at
        ) VALUES (
            v_deposit_account_id,
            v_tx_date,
            v_period_year,
            v_period_month,
            'withdrawal',
            p_paid_deposit,
            'Belanja Toko di Kasir POS (' || p_sale_number || ')',
            p_sale_number,
            'potong_simpanan_belanja',
            'Transaksi penjualan POS ID: ' || v_sale_id::text,
            v_created_by_uuid,
            v_now
        );
    END IF;

    -- H. Catat Arus Kas Masuk dengan transaction_date = v_tx_date & deskripsi lengkap
    IF v_effective_paid_cash > 0 THEN
        IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'cash_flow') THEN
            BEGIN
                IF p_member_id IS NOT NULL THEN
                    SELECT NULLIF(TRIM(nrp), ''), NULLIF(TRIM(nama), '')
                    INTO v_member_nrp, v_member_nama
                    FROM public.anggota
                    WHERE id = p_member_id;

                    IF v_member_nrp IS NOT NULL AND v_member_nrp <> '-' AND v_member_nama IS NOT NULL AND v_member_nama <> '-' THEN
                        v_buyer_info := v_member_nrp || ' - ' || v_member_nama;
                    ELSIF v_member_nama IS NOT NULL AND v_member_nama <> '-' THEN
                        v_buyer_info := v_member_nama;
                    ELSIF v_member_nrp IS NOT NULL AND v_member_nrp <> '-' THEN
                        v_buyer_info := v_member_nrp;
                    ELSE
                        v_buyer_info := 'Pelanggan Umum';
                    END IF;
                END IF;

                v_formatted_cash := REPLACE(TRIM(TO_CHAR(ROUND(v_effective_paid_cash), 'FM999,999,999,990')), ',', '.');
                v_cf_description := 'Penjualan Tunai (' || p_sale_number || ') — ' || v_buyer_info || ' (Rp ' || v_formatted_cash || ')';

                INSERT INTO public.cash_flow (
                    direction,
                    amount,
                    category,
                    reference_id,
                    description,
                    transaction_date,
                    created_at
                ) VALUES (
                    'in',
                    v_effective_paid_cash,
                    'penjualan_tunai',
                    v_sale_id,
                    v_cf_description,
                    v_tx_date,
                    v_now
                );
            EXCEPTION
                WHEN OTHERS THEN
                    NULL;
            END;
        END IF;
    END IF;

    -- I. Return Output Sukses
    RETURN jsonb_build_object(
        'success', true,
        'sale_id', v_sale_id,
        'sale_number', p_sale_number,
        'transaction_date', v_tx_date,
        'period_year', v_period_year,
        'period_month', v_period_month,
        'message', 'Transaksi kasir POS berhasil diproses secara atomik.'
    );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

GRANT EXECUTE ON FUNCTION public.process_pos_checkout(
    TEXT, UUID, UUID, TEXT, NUMERIC, NUMERIC, NUMERIC, TEXT, NUMERIC, NUMERIC, NUMERIC, JSONB, DATE
) TO authenticated, anon, service_role;

DROP FUNCTION IF EXISTS public.process_pos_deposit_payment(
    UUID, NUMERIC, UUID, TEXT, UUID
);

CREATE OR REPLACE FUNCTION public.process_pos_deposit_payment(
  p_member_id UUID,
  p_amount NUMERIC,
  p_sale_id UUID,
  p_invoice_number TEXT,
  p_cashier_id UUID DEFAULT NULL,
  p_transaction_date DATE DEFAULT NULL
) RETURNS JSONB AS $$
DECLARE
  v_deposit_account_id UUID;
  v_current_balance NUMERIC := 0;
  v_now TIMESTAMPTZ := TIMEZONE('utc'::text, NOW());
  v_tx_date DATE;
  v_for_year INTEGER;
  v_for_month INTEGER;
BEGIN
  v_tx_date := COALESCE(p_transaction_date, (v_now AT TIME ZONE 'Asia/Jakarta')::date, CURRENT_DATE);
  v_for_year := EXTRACT(YEAR FROM v_tx_date)::INTEGER;
  v_for_month := EXTRACT(MONTH FROM v_tx_date)::INTEGER;

  IF p_amount IS NULL OR p_amount <= 0 THEN
    RETURN jsonb_build_object('success', false, 'message', 'Nominal pemotongan simpanan harus lebih besar dari 0.');
  END IF;

  SELECT md.id INTO v_deposit_account_id
  FROM public.member_deposits md
  JOIN public.deposit_types dt ON dt.id = md.deposit_type_id
  WHERE md.member_id = p_member_id
    AND (dt.code = 'BELANJA' OR dt.code = 'SB' OR dt.name ILIKE '%belanja%')
    AND md.is_terminated = false
  LIMIT 1;

  IF v_deposit_account_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'message', 'Anggota tidak memiliki rekening Simpanan Belanja aktif.');
  END IF;

  SELECT COALESCE(
    SUM(
      CASE
        WHEN transaction_type = 'deposit' THEN amount
        WHEN transaction_type = 'withdrawal' THEN -amount
        ELSE 0
      END
    ), 0
  ) INTO v_current_balance
  FROM public.deposit_transactions
  WHERE member_deposit_id = v_deposit_account_id;

  IF v_current_balance < p_amount THEN
    RETURN jsonb_build_object(
      'success', false,
      'message', 'Saldo Simpanan Belanja tidak mencukupi (Saldo: Rp ' || v_current_balance::text || ', Dibutuhkan: Rp ' || p_amount::text || ')'
    );
  END IF;

  INSERT INTO public.deposit_transactions (
    member_deposit_id,
    transaction_date,
    for_year,
    for_month,
    transaction_type,
    amount,
    description,
    reference_no,
    payment_method,
    notes,
    created_by,
    created_at
  ) VALUES (
    v_deposit_account_id,
    v_tx_date,
    v_for_year,
    v_for_month,
    'withdrawal',
    p_amount,
    'Belanja Toko di Kasir POS (' || p_invoice_number || ')',
    p_invoice_number,
    'potong_simpanan_belanja',
    'Transaksi penjualan POS ID: ' || COALESCE(p_sale_id::text, '-'),
    p_cashier_id,
    v_now
  );

  RETURN jsonb_build_object(
    'success', true,
    'remaining_balance', v_current_balance - p_amount,
    'deducted_amount', p_amount,
    'transaction_date', v_tx_date,
    'for_year', v_for_year,
    'for_month', v_for_month
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

GRANT EXECUTE ON FUNCTION public.process_pos_deposit_payment(
    UUID, NUMERIC, UUID, TEXT, UUID, DATE
) TO authenticated, anon, service_role;

NOTIFY pgrst, 'reload schema';
