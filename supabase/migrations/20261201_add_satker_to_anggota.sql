ALTER TABLE public.anggota
  ADD COLUMN IF NOT EXISTS satker TEXT;

CREATE INDEX IF NOT EXISTS idx_anggota_satker ON public.anggota (satker);

COMMENT ON COLUMN public.anggota.satker IS 'Satuan kerja / tempat tugas anggota koperasi (misal: PITU, NGAWI, GENENG)';
