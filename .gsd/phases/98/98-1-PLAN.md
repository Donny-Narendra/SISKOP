---
phase: 98
plan: 1
wave: 1
depends_on: []
files_modified:
  - supabase/migrations/20261130_create_monthly_member_summaries.sql
  - src/services/monthlyClosingService.ts
autonomous: true
gap_closure: false

must_haves:
  truths:
    - "Tabel public.monthly_member_summaries tersedia dengan UNIQUE (fiscal_year, period_month, member_id), FK CASCADE, index komposit & FK, trigger updated_at idempoten, dan RLS staff/admin."
    - "Tabel public.monthly_closings memiliki 6 kolom pelengkap YTD & opname (monthly_opname_impact, ytd_revenue, ytd_cogs, ytd_financing_margin, ytd_opname_impact, ytd_opex) melalui ALTER TABLE ... ADD COLUMN IF NOT EXISTS."
    - "Kontrak TypeScript MonthlyMemberSummaryRow, MonthlyMemberSummaryRecord, MonthlyClosingSnapshot, dan MonthlyClosingRecord terdefinisi backward-compatible tanpa mematahkan fixture uji yang sudah ada."
  artifacts:
    - "supabase/migrations/20261130_create_monthly_member_summaries.sql"
    - "src/services/monthlyClosingService.ts"
---

# Plan 98.1: Skema Database `monthly_member_summaries`, Kolom YTD `monthly_closings` & Kontrak Tipe TypeScript

## Objective
Menyediakan fondasi basis data PostgreSQL/Supabase untuk snapshot bulanan per anggota (`public.monthly_member_summaries`) serta 6 kolom akumulasi YTD & koreksi opname pada `public.monthly_closings` yang dibutuhkan untuk estafet bulan demi bulan (*Roll-Forward*), sekaligus mendefinisikan tipe TypeScript kontraknya pada `src/services/monthlyClosingService.ts` secara backward-compatible.

## Context
Load these files for context:
- `.gsd/SPEC.md`
- `.gsd/ROADMAP.md` (`### Phase 98:`)
- `.gsd/phases/98/RESEARCH.md` (Section 1: Migration & DB Schema Conventions)
- `supabase/migrations/037_create_monthly_closings.sql`
- `supabase/migrations/20261129_create_failed_debits.sql`
- `src/services/monthlyClosingService.ts` (lines 1-190)

## Tasks

<task type="auto">
  <name>Create Migration 20261130_create_monthly_member_summaries.sql with YTD Extensions, Indexes, Trigger & RLS</name>
  <files>
    supabase/migrations/20261130_create_monthly_member_summaries.sql
  </files>
  <action>
    Buat berkas migrasi baru `supabase/migrations/20261130_create_monthly_member_summaries.sql` (mengikuti konvensi penamaan kronologis terbaru `20261129_create_failed_debits.sql` dan tidak memakai nomor `045_` yang sudah terpakai oleh `045_add_min_remaining_thp_to_koperasi_profile.sql`).

    Steps:
    1. Tambahkan 6 kolom YTD & opname yang hilang ke `public.monthly_closings` secara idempoten:
       ```sql
       ALTER TABLE public.monthly_closings
         ADD COLUMN IF NOT EXISTS monthly_opname_impact numeric NOT NULL DEFAULT 0,
         ADD COLUMN IF NOT EXISTS ytd_revenue numeric NOT NULL DEFAULT 0,
         ADD COLUMN IF NOT EXISTS ytd_cogs numeric NOT NULL DEFAULT 0,
         ADD COLUMN IF NOT EXISTS ytd_financing_margin numeric NOT NULL DEFAULT 0,
         ADD COLUMN IF NOT EXISTS ytd_opname_impact numeric NOT NULL DEFAULT 0,
         ADD COLUMN IF NOT EXISTS ytd_opex numeric NOT NULL DEFAULT 0;
       ```
    2. Buat tabel `public.monthly_member_summaries` dengan kolom lengkap:
       - `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
       - `monthly_closing_id uuid REFERENCES public.monthly_closings(id) ON DELETE CASCADE`
       - `fiscal_year integer NOT NULL`
       - `period_month integer NOT NULL CHECK (period_month >= 1 AND period_month <= 12)`
       - `member_id uuid NOT NULL REFERENCES public.anggota(id) ON DELETE CASCADE`
       - `member_nrp text NOT NULL`
       - `member_name text NOT NULL`
       - `member_status text NOT NULL DEFAULT 'ACTIVE' CHECK (member_status IN ('ACTIVE', 'RESIGNED'))`
       - Simpanan Pokok: `opening_pokok`, `in_pokok`, `out_pokok`, `closing_pokok` (`numeric NOT NULL DEFAULT 0`)
       - Simpanan Wajib: `opening_wajib`, `in_wajib`, `out_wajib`, `closing_wajib` (`numeric NOT NULL DEFAULT 0`)
       - Simpanan Belanja: `opening_belanja`, `in_belanja`, `out_belanja`, `closing_belanja` (`numeric NOT NULL DEFAULT 0`)
       - Simpanan Lebaran: `opening_lebaran`, `in_lebaran`, `out_lebaran`, `closing_lebaran` (`numeric NOT NULL DEFAULT 0`)
       - Total Simpanan: `closing_savings_total` (`numeric NOT NULL DEFAULT 0`)
       - Piutang Pinjaman: `opening_loan`, `new_loan`, `paid_loan`, `closing_loan` (`numeric NOT NULL DEFAULT 0`)
       - Piutang Bon Toko: `opening_store_credit`, `new_store_credit`, `paid_store_credit`, `closing_store_credit` (`numeric NOT NULL DEFAULT 0`)
       - Kontribusi SHU Anggota: `monthly_shopping`, `ytd_shopping`, `monthly_loan_margin`, `ytd_loan_margin` (`numeric NOT NULL DEFAULT 0`)
       - Timestamps: `created_at timestamptz NOT NULL DEFAULT now()`, `updated_at timestamptz NOT NULL DEFAULT now()`
       - Constraint: `UNIQUE (fiscal_year, period_month, member_id)`
    3. Buat indeks eksplisit untuk semua FK dan jalur kueri:
       - `idx_mms_year_month` ON `(fiscal_year, period_month)`
       - `idx_mms_member_year_month` ON `(member_id, fiscal_year, period_month)`
       - `idx_mms_closing_id` ON `(monthly_closing_id)`
       - `idx_mms_year_month_status` ON `(fiscal_year, period_month, member_status)`
    4. Definisikan fungsi trigger `public.set_monthly_member_summaries_updated_at()` (`LANGUAGE plpgsql`, `SET search_path = public`) dan pasang `BEFORE UPDATE ON public.monthly_member_summaries` secara idempoten (`DROP TRIGGER IF EXISTS ...; CREATE TRIGGER ...;`).
    5. Aktifkan RLS (`ENABLE ROW LEVEL SECURITY`) dan terapkan pola kebijakan persis seperti `037_create_monthly_closings.sql`:
       - Policy `SELECT` memakai `USING ((SELECT public.is_active_staff()))`
       - Policy `ALL` memakai `USING ((SELECT public.is_admin())) WITH CHECK ((SELECT public.is_admin()))`
       - `GRANT ALL ON TABLE public.monthly_member_summaries TO authenticated, service_role;`
       - Tutup file dengan `NOTIFY pgrst, 'reload schema';`.

    AVOID: Menggunakan nomor migrasi `045_*` (sudah terpakai) atau kebijakan RLS permisif `USING (true)` karena bertentangan dengan standar keamanan `037_create_monthly_closings.sql`.
    USE: `(SELECT public.is_active_staff())` dan `(SELECT public.is_admin())` dengan scalar subquery agar sesuai best practice RLS Postgres.
  </action>
  <verify>
    Periksa isi SQL dengan `node -e "const fs=require('fs'); const s=fs.readFileSync('supabase/migrations/20261130_create_monthly_member_summaries.sql','utf8'); const checks=['CREATE TABLE IF NOT EXISTS public.monthly_member_summaries','UNIQUE (fiscal_year, period_month, member_id)','idx_mms_year_month','idx_mms_member_year_month','idx_mms_closing_id','set_monthly_member_summaries_updated_at','is_active_staff','is_admin','monthly_opname_impact','ytd_revenue','NOTIFY pgrst']; const missing=checks.filter(c=>!s.includes(c)); if(missing.length) throw new Error('Missing: '+missing.join(',')); console.log('SQL checks passed');"`.
  </verify>
  <done>
    File `supabase/migrations/20261130_create_monthly_member_summaries.sql` ada, lengkap dengan seluruh kolom, constraint unik, 4 indeks eksplisit, trigger `updated_at`, RLS `is_active_staff`/`is_admin`, `ALTER TABLE monthly_closings`, dan `NOTIFY pgrst, 'reload schema'`.
  </done>
</task>

<task type="auto">
  <name>Add Phase 98 Member Summary & Roll-Forward TypeScript Contracts in monthlyClosingService.ts</name>
  <files>
    src/services/monthlyClosingService.ts
  </files>
  <action>
    Perbarui bagian definisi tipe dan mapper pada `src/services/monthlyClosingService.ts` (baris 9-189) agar kontrak data snapshot per anggota dan kolom YTD baru siap dipakai seluruh wave berikutnya tanpa mematahkan pemanggil atau test fixture lama.

    Steps:
    1. Tambahkan dan ekspor `MonthlyMemberSummaryStatus = 'ACTIVE' | 'RESIGNED'` dan interface `MonthlyMemberSummaryRow`:
       - `memberId: string`, `memberNrp: string`, `memberName: string`, `memberStatus: MonthlyMemberSummaryStatus`
       - `openingPokok`, `inPokok`, `outPokok`, `closingPokok`: `number`
       - `openingWajib`, `inWajib`, `outWajib`, `closingWajib`: `number`
       - `openingBelanja`, `inBelanja`, `outBelanja`, `closingBelanja`: `number`
       - `openingLebaran`, `inLebaran`, `outLebaran`, `closingLebaran`: `number`
       - `closingSavingsTotal`: `number`
       - `openingLoan`, `newLoan`, `paidLoan`, `closingLoan`: `number`
       - `openingStoreCredit`, `newStoreCredit`, `paidStoreCredit`, `closingStoreCredit`: `number`
       - `monthlyShopping`, `ytdShopping`, `monthlyLoanMargin`, `ytdLoanMargin`: `number`
    2. Tambahkan dan ekspor interface `MonthlyMemberSummaryRecord` yang merepresentasikan row database `public.monthly_member_summaries` (snake_case lengkap termasuk `id`, `monthly_closing_id`, `fiscal_year`, `period_month`, `member_id`, `member_nrp`, `member_name`, `member_status`, seluruh kolom `opening_*`/`in_*`/`out_*`/`closing_*`/`monthly_*`/`ytd_*`, `created_at`, `updated_at`), serta helper mapper `mapMonthlyMemberSummaryRow`, konverter `toMonthlyMemberSummaryRow(rec: MonthlyMemberSummaryRecord): MonthlyMemberSummaryRow`, dan helper `buildSnapshotFromClosingRecord(rec: MonthlyClosingRecord, memberSummaries?: MonthlyMemberSummaryRow[]): MonthlyClosingSnapshot` (yang menurunkan `monthlyGrossProfit = monthly_revenue - monthly_cogs` dan `ytdGrossProfit = (ytd_revenue ?? 0) - (ytd_cogs ?? 0)` sehingga tidak duplikatif di UI callers).
    3. Perluas `MonthlyClosingSnapshot` dengan field opsional:
       - `memberSummaries?: MonthlyMemberSummaryRow[];`
       - `rollForwardSource?: { fiscalYear: number; periodMonth: number; mode: 'roll_forward' | 'bootstrap' } | null;`
    4. Perluas `MonthlyClosingRecord` dengan 6 field opsional (`?: number`) agar fixture eksisting di `TutupBuku.test.tsx` & `yearEndClosingPdf.test.ts` tetap kompatibel:
       - `monthly_opname_impact?: number;`
       - `ytd_revenue?: number;`
       - `ytd_cogs?: number;`
       - `ytd_financing_margin?: number;`
       - `ytd_opname_impact?: number;`
       - `ytd_opex?: number;`
       Dan perbarui `mapMonthlyClosingRow(row)` agar memetakan 6 field tersebut (`Number(row.ytd_revenue ?? 0)`, dst.).

    AVOID: Menjadikan 6 field YTD pada `MonthlyClosingRecord` wajib (non-optional) karena akan mematahkan fixture uji di `TutupBuku.test.tsx:190-222` dan `yearEndClosingPdf.test.ts:86-117`.
    USE: Properti opsional (`?: number`) pada `MonthlyClosingRecord` dan nilai default `0` di `mapMonthlyClosingRow`.
  </action>
  <verify>
    Jalankan `npx tsc --noEmit && npx vitest run src/services/monthlyClosingService.test.ts src/pages/admin/TutupBuku.test.tsx src/utils/yearEndClosingPdf.test.ts`.
  </verify>
  <done>
    Seluruh tipe baru diekspor dari `src/services/monthlyClosingService.ts`, `npx tsc --noEmit` keluar dengan kode 0, dan seluruh test existing tetap lulus.
  </done>
</task>

## Must-Haves
- [ ] `supabase/migrations/20261130_create_monthly_member_summaries.sql` membuat tabel `public.monthly_member_summaries`, index FK/komposit, trigger `updated_at`, RLS staff/admin, serta menambahkan 6 kolom YTD/opname pada `public.monthly_closings`.
- [ ] Kontrak TypeScript di `src/services/monthlyClosingService.ts` diekspor lengkap dan backward-compatible.

## Success Criteria
- [ ] Verifikasi struktur SQL lolos 100%.
- [ ] `npx tsc --noEmit` exit code 0 dan test fixture existing (`TutupBuku.test.tsx`, `yearEndClosingPdf.test.ts`, `monthlyClosingService.test.ts`) lulus 100%.
