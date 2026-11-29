-- Migration: 20261129_create_failed_debits.sql
-- Description: Membuat tabel public.failed_debits dan public.failed_debit_transactions
--              untuk modul Gagal Debet (Dana Talangan tanpa tenor/THP/approval).

CREATE TABLE IF NOT EXISTS public.failed_debits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id uuid NOT NULL REFERENCES public.anggota(id) ON DELETE CASCADE,
  total_principal numeric NOT NULL DEFAULT 0 CHECK (total_principal >= 0),
  total_paid numeric NOT NULL DEFAULT 0 CHECK (total_paid >= 0),
  remaining_balance numeric NOT NULL DEFAULT 0 CHECK (remaining_balance >= 0),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paid_off')),
  notes text,
  created_by uuid REFERENCES auth.users(id),
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.failed_debit_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  failed_debit_id uuid NOT NULL REFERENCES public.failed_debits(id) ON DELETE CASCADE,
  member_id uuid NOT NULL REFERENCES public.anggota(id) ON DELETE CASCADE,
  tx_type text NOT NULL CHECK (tx_type IN ('disbursement', 'topup', 'note_adjustment', 'payment')),
  amount numeric NOT NULL DEFAULT 0 CHECK (amount >= 0),
  balance_after numeric NOT NULL DEFAULT 0 CHECK (balance_after >= 0),
  payment_method text,
  receipt_number text,
  tx_date date NOT NULL DEFAULT CURRENT_DATE,
  description text NOT NULL,
  created_by uuid REFERENCES auth.users(id),
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

-- Menjamin maksimal 1 rekening gagal debet berstatus 'active' per anggota
CREATE UNIQUE INDEX IF NOT EXISTS uq_failed_debits_one_active_per_member
  ON public.failed_debits(member_id)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_failed_debits_member_status
  ON public.failed_debits(member_id, status);

CREATE INDEX IF NOT EXISTS idx_failed_debit_tx_parent
  ON public.failed_debit_transactions(failed_debit_id, tx_date, created_at);

CREATE INDEX IF NOT EXISTS idx_failed_debit_tx_member
  ON public.failed_debit_transactions(member_id);

ALTER TABLE public.failed_debits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.failed_debit_transactions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow authenticated manage failed_debits" ON public.failed_debits;
CREATE POLICY "Allow authenticated manage failed_debits"
  ON public.failed_debits
  FOR ALL
  TO authenticated
  USING ((SELECT auth.role()) = 'authenticated')
  WITH CHECK ((SELECT auth.role()) = 'authenticated');

DROP POLICY IF EXISTS "Allow authenticated manage failed_debit_transactions" ON public.failed_debit_transactions;
CREATE POLICY "Allow authenticated manage failed_debit_transactions"
  ON public.failed_debit_transactions
  FOR ALL
  TO authenticated
  USING ((SELECT auth.role()) = 'authenticated')
  WITH CHECK ((SELECT auth.role()) = 'authenticated');

GRANT ALL ON TABLE public.failed_debits TO authenticated, service_role;
GRANT ALL ON TABLE public.failed_debit_transactions TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
