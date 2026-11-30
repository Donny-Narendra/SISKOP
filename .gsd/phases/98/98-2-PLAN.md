---
phase: 98
plan: 2
wave: 2
depends_on:
  - 98-1
files_modified:
  - src/services/monthlyClosingService.ts
  - src/services/monthlyClosingService.test.ts
autonomous: true
gap_closure: false

must_haves:
  truths:
    - "calculateMonthlySnapshot mengimplementasikan Roll-Forward bulan demi bulan dari arsip M-1 (atau Des Y-1 untuk Jan dengan reset YTD SHU ke bulan 1) serta fallback aman untuk arsip legacy pra-Phase-98 dan bootstrap pra-arsip."
    - "Anggota RESIGNED yang dikliring lewat process_instant_payoff_clearance tercatat di bulan kliring dengan saldo akhir Rp 0 (memicu pengurang simpanan/piutang yang klop dengan kas keluar), lalu tidak dibawa pada bulan M+1 dst."
    - "Sisa pinjaman memperlakukan TOPUP_COMPENSATION, SALDO_AWAL_MIGRASI, dan pelunasan kliring secara akurat sehingga opening_loan + new_loan - paid_loan == closing_loan dan SUM(closing_loan) === totalLoanReceivable, sementara margin mengecualikan TOPUP_COMPENSATION & SALDO_AWAL."
    - "store_credit_payments lintas bulan di-chunk-resolve lewat sale_id ke sales.member_id."
    - "saveMonthlyClosing memvalidasi urutan bulan, menyimpan batch chunk-250 ke monthly_member_summaries, menjalankan Soft Archive Cascade Refresh ke bulan M+1..12 tanpa merubah notulensi mereka, dan TIDAK pernah menulis ke public.audit_logs."
  artifacts:
    - "src/services/monthlyClosingService.ts"
    - "src/services/monthlyClosingService.test.ts"
---

# Plan 98.2: Mesin Estafet Bulanan (*Roll-Forward*), Snapshot Per Anggota, Validasi Urutan & Cascade Refresh

## Objective
Mengubah `src/services/monthlyClosingService.ts` menjadi mesin pembukuan estafet bulanan (*Incremental Roll-Forward*) yang menghitung saldo awal, mutasi masuk/keluar, dan saldo akhir per anggota beserta akumulasi SHU YTD, menegakkan validasi pengesahan berurutan, menjalankan *Soft Archive Cascade Refresh* untuk bulan `M+1..12` yang sudah disahkan, dan menghapus seluruh penulisan ke `public.audit_logs`.

## Context
Load these files for context:
- `.gsd/SPEC.md`
- `.gsd/ROADMAP.md` (`### Phase 98:`)
- `.gsd/phases/98/RESEARCH.md` (Section 2 & Section 3)
- `src/services/monthlyClosingService.ts`
- `src/services/monthlyClosingService.test.ts`
- `src/utils/clearanceCashFlowFormat.ts` (`isResignedMemberRecord`, `stripResignedNrpPrefix`, `isMemberClearanceCategory`, `isClearanceWithdrawalTx`, `isClearanceLoanRepayment`)
- `src/services/orphanAuditService.ts` (`filterRedundantLegacySaldoAwalRepayments`)

## Tasks

<task type="auto">
  <name>Implement Incremental Roll-Forward & Per-Member Snapshot Engine in calculateMonthlySnapshot</name>
  <files>
    src/services/monthlyClosingService.ts
  </files>
  <action>
    Refactor `calculateMonthlySnapshot(year, month)` di `src/services/monthlyClosingService.ts` agar menggunakan arsip bulan sebelumnya `(prevYear, prevMonth)` sebagai saldo awal bila tersedia dan valid, sekaligus menangani seluruh edge case kritis dari penelitian codebase:

    Steps:
    1. **Resolusi Periode Sebelumnya & Legacy Fallback Guard:**
       - Tentukan `prevPeriod = month === 1 ? { year: year - 1, month: 12 } : { year, month: month - 1 }`.
       - Query `monthly_closings` untuk `(prevPeriod.year, prevPeriod.month)` (via helper aman `fetchApprovedMonthlyClosing(y, m)` yang toleran terhadap tabel/kolom belum tersedia atau mock parsial).
       - Jika `prevClosing` ditemukan, muat juga `prevMemberSummaries = await getMonthlyMemberSummaries(prevPeriod.year, prevPeriod.month)`.
       - Deteksi arsip *legacy* pra-Phase-98:
         - `hasValidMemberRollForward = Boolean(prevClosing && prevMemberSummaries.length > 0)`.
         - `hasValidSameYearYtdRollForward`: untuk `month === 1` selalu mulai akumulasi baru dari Jan; untuk `month > 1` gunakan `prevClosing` hanya jika `prevClosing.ytd_net_shu === 0` ATAU setidaknya salah satu dari `(ytd_revenue, ytd_cogs, ytd_financing_margin, ytd_opname_impact, ytd_opex)` bernilai non-zero (jika semua 5 kolom YTD = `0` padahal `ytd_net_shu !== 0`, tandai legacy dan lakukan scan YTD `1 Jan .. monthEndDate`).
       - Set `rollForwardSource`: `{ fiscalYear: prevPeriod.year, periodMonth: prevPeriod.month, mode: 'roll_forward' }` jika `hasValidMemberRollForward`, atau `{ fiscalYear: year, periodMonth: month, mode: 'bootstrap' }` jika belum ada snapshot anggota bulan sebelumnya.

    2. **Estafet Kas (`openingCashBalance`, `monthlyCashIn`, `monthlyCashOut`, `closingCashBalance`):**
       - Jika `prevClosing` ada: `openingCashBalance = Math.round(prevClosing.closing_cash_balance)` dan **hanya** scan `cash_flow` & `sales` di rentang `[monthStartDate..monthEndDate]` untuk mutasi kas bulan `M` (dan pos unlinked sales bulan `M`).
       - Jika `prevClosing` tidak ada: tetap jalankan bootstrap scan `< monthStartDate` untuk `openingCashBalance`.
       - Deduplikasi entri clearance via `deduplicateClearanceRowsInMemory`.

    3. **Siklus Anggota `RESIGNED` & Resolusi Tanggal Kliring:**
       - Muat `anggota` (`id, nrp, nama, status, membership_status, updated_at` dengan fallback kolom jika `membership_status`/`updated_at` tak ada), `member_clearance_logs` (`anggota_id, created_at` dengan `isMissingTableOrSchemaErr` fallback), dan sinyal kliring dari `cash_flow` (`isMemberClearanceCategory`), `deposit_transactions` (`isClearanceWithdrawalTx` atau `transaction_type === 'termination'`), dan `loan_repayments` (`isClearanceLoanRepayment`).
       - Tentukan `clearanceDate` tiap anggota `isResignedMemberRecord(m)` dengan urutan prioritas dari `cashFlowAuditService.ts:1253-1272`: `member_clearance_logs.created_at` -> `cash_flow` clearance -> `deposit_transactions` clearance -> `loan_repayments` clearance -> `anggota.updated_at` (JANGAN pakai fallback `new Date()` bila kelima sumber kosong — biarkan `''` agar anggota keluar historis tanpa tanggal kliring & bersaldo 0 tetap terlewati seperti test `m-resigned`).
       - Bersihkan NRP menggunakan `stripResignedNrpPrefix(m.nrp)`.
       - Aturan keanggotaan pada bulan `M`:
         - Aktif (`isActiveMember(m)`): selalu masuk dengan `memberStatus: 'ACTIVE'`.
         - Keluar (`isResignedMemberRecord(m)`):
           - Jika `clearanceDate > monthEndDate`: pada akhir bulan `M` anggota masih aktif -> perlakukan sebagai `'ACTIVE'` pada bulan `M`.
           - Jika `(clearanceDate >= monthStartDate && clearanceDate <= monthEndDate)` ATAU anggota masih bersaldo `> 0` di `prevMemberSummaries` (`M-1`): masukkan ke `memberSummaries` bulan `M` dengan `memberStatus: 'RESIGNED'`; hitung mutasi bulan `M`, lalu bila `opening + in - out > 0` tanpa transaksi withdrawal eksplisit pada simpanan atau residual piutang pinjaman/bon toko pasca-kliring, sintesiskan ke `out_{bucket}` / `paid_loan` / `paid_store_credit` agar `closing_savings_total = 0`, `closing_loan = 0`, dan `closing_store_credit = 0` (seimbang dengan kas keluar `KLIRING_ANGGOTA_KELUAR`).
           - Selain itu (`clearanceDate < monthStartDate` atau `''` dan saldo `M-1 == 0` dan nihil mutasi bulan `M`): keluarkan dari `memberSummaries` bulan `M`.

    4. **Perhitungan 4 Simpanan (`POKOK`, `WAJIB`, `BELANJA`, `LEBARAN`) per Anggota:**
       - Jika `hasValidMemberRollForward`: `opening_{bucket} = prevMember.closing_{bucket}`, scan hanya `deposit_transactions` di bulan `M` (`created_at` dalam `[monthStartDate..monthEndDate]`, atau `for_year === year && for_month === month` jika `created_at` kosong).
       - Jika bootstrap: untuk `member_deposits` yang memiliki riwayat transaksi di `deposit_transactions`, `opening_{bucket}` = net mutasi `< monthStartDate`; bila `!mdHasAnyTx.has(mdId)` gunakan `Math.max(0, Number(md.balance || 0))`.
       - `closing_{bucket} = Math.max(0, Math.round(opening_{bucket} + in_{bucket} - out_{bucket}))`, `closing_savings_total = closing_pokok + closing_wajib + closing_belanja + closing_lebaran`.
       - Pastikan `savingsPokok = SUM(member.closingPokok)`, ..., `totalSavingsBalance = SUM(member.closingSavingsTotal)`.

    5. **Perhitungan Piutang Pinjaman (`loans` & `loan_repayments`) dan Margin Pembiayaan:**
       - Jangan memfilter keluar `paid_off` / `completed` / `lunas` / `paid`! Hanya kecualikan pinjaman draft/ditolak (`pending`, `rejected`).
       - Terapkan `filterRedundantLegacySaldoAwalRepayments` per `loan_id` sebelum menghitung angsuran.
       - Untuk rekonsiliasi baki piutang (`opening_loan`, `new_loan`, `paid_loan`, `closing_loan`): **SERTAKAN** `TOPUP_COMPENSATION`, `SALDO_AWAL_MIGRASI`, dan pelunasan kliring karena `sisa_pinjaman` berkurang sebesar total `amount_paid`.
       - Untuk perhitungan margin SHU (`monthly_loan_margin`, `monthlyFinancingMargin`): **KECUALIKAN** `SALDO_AWAL` dan `TOPUP_COMPENSATION`.
       - Dalam mode roll-forward: `opening_loan = prevMember.closing_loan`, `new_loan` = total `principal_amount ?? amount` pinjaman anggota dengan `effectiveDate` di bulan `M`, `paid_loan` = total `amount_paid` di bulan `M`, `closing_loan = Math.max(0, Math.round(opening_loan + new_loan - paid_loan))` (dan `0` jika `RESIGNED` kliring bulan `M`).
       - Dalam mode bootstrap: hitung `remainingAtMonthStart` dan `remainingAtMonthEnd` per pinjaman (`isClosedStatus ? 0 : Math.max(0, sisa_pinjaman)` + pembayaran valid setelah cutoff), sehingga `opening_loan + new_loan - paid_loan === closing_loan`.
       - `activeLoanCount` = jumlah berkas pinjaman (`loan`) dengan `remainingAtMonthEnd > 0`, dan `totalLoanReceivable = SUM(member.closingLoan)`.

    6. **Perhitungan Bon Toko (`sales` & `store_credit_payments`) & Kontribusi Belanja/Margin YTD:**
       - Untuk `store_credit_payments` dalam periode: kumpulkan `missingSaleIds` yang belum ada di `saleToMember` dan resolve via `fetchInChunks('sales', 'id, member_id', 'id', missingSaleIds, 250)`.
       - `new_store_credit` = `SUM(paid_credit)` penjualan completed bulan `M` milik anggota; `paid_store_credit` = `SUM(store_credit_payments.amount)` bulan `M` hasil mapping `sale_id -> member_id`.
       - `closing_store_credit = Math.max(0, Math.round(opening_store_credit + new_store_credit - paid_store_credit))` (dan `0` jika `RESIGNED` kliring bulan `M`).
       - `monthly_shopping` = `SUM(total_amount)` penjualan completed bulan `M` milik anggota. `monthly_loan_margin` = margin terealisasi bulan `M` milik anggota.
       - Akumulasi YTD per anggota: jika `month === 1`, `ytd_shopping = monthly_shopping` dan `ytd_loan_margin = monthly_loan_margin`; jika `hasValidMemberRollForward`, `ytd_shopping = prevMember.ytd_shopping + monthly_shopping` dan `ytd_loan_margin = prevMember.ytd_loan_margin + monthly_loan_margin`; else scan `1 Jan .. monthEndDate`.
       - Kembalikan `memberSummaries` terurut rapi berdasarkan `memberNrp` ascending (`localeCompare` numeric) dan `rollForwardSource`.

    AVOID: Membuang `TOPUP_COMPENSATION` saat menghitung `paid_loan`, atau melewatkan `paid_off` loans pada rekonstruksi historis, atau menulis `new Date()` sebagai fallback `clearanceDate` untuk `RESIGNED` historis tanpa tanggal kliring.
    USE: Helper `filterRedundantLegacySaldoAwalRepayments`, `stripResignedNrpPrefix`, `isResignedMemberRecord`, dan `fetchInChunks` dengan ukuran 250.
  </action>
  <verify>
    Jalankan `npx tsc --noEmit && npx vitest run src/services/monthlyClosingService.test.ts`.
  </verify>
  <done>
    `calculateMonthlySnapshot` menghasilkan snapshot agregat dan array `memberSummaries` yang klop 100% (`SUM(closing_*) === aggregate`) untuk skenario bootstrap, roll-forward lintas bulan, Januari reset YTD, `RESIGNED` kliring, `TOPUP_COMPENSATION`, `store_credit_payments` lintas bulan, dan fallback legacy pra-Phase-98.
  </done>
</task>

<task type="auto">
  <name>Implement getMonthlyMemberSummaries, Sequential Validation, Batch Upsert, Cascade Refresh & Remove Audit Log Writes</name>
  <files>
    src/services/monthlyClosingService.ts
  </files>
  <action>
    Perbarui `saveMonthlyClosing` dan tambahkan fungsi `getMonthlyMemberSummaries` di `src/services/monthlyClosingService.ts`.

    Steps:
    1. **HAPUS Penulisan `audit_logs` secara total:**
       - Hapus `import { insertAuditLog } from './auditService';` (baris 7).
       - Hapus seluruh blok `try { await insertAuditLog(...); } catch ...` dari `saveMonthlyClosing` (baris 886-899). Pastikan tidak ada pemanggilan ke `audit_logs` atau `insertAuditLog` di mana pun pada `monthlyClosingService.ts`.
    2. **Ekspor `getMonthlyMemberSummaries(year: number, month: number): Promise<MonthlyMemberSummaryRecord[]>`:**
       - Gunakan `fetchAllPaginatedSafe` ke `public.monthly_member_summaries` dengan filter `.eq('fiscal_year', year).eq('period_month', month)` dan `.order('member_nrp', { ascending: true })`.
       - Bila `isMissingTableOrSchemaErr(res.error)` kembalikan `[]` dengan aman tanpa melempar error.
    3. **Validasi Urutan Bulan pada `saveMonthlyClosing(payload, options?: { skipCascade?: boolean })`:**
       - Sebelum menyimpan bulan `M = snapshot.periodMonth`, ambil arsip `existing = await getMonthlyClosingsByYear(snapshot.fiscalYear)`.
       - Jika `M > 1`, periksa apakah ada bulan `< M` di `existing` (`const hasEarlierApproved = existing.some(r => r.period_month < M)`), dan `M - 1` belum ada di `existing` (`!existing.some(r => r.period_month === M - 1)`).
       - Jika kondisi tersebut terpenuhi (dan bukan internal cascade), lempar `new Error(\`Harap sahkan Rekap Akhir Bulan ${getMonthNameId(M - 1)} terlebih dahulu agar estafet saldo awal berurutan.\`)`.
    4. **Simpan `monthly_closings` (termasuk 6 kolom YTD/opname baru) & Batch-Upsert `monthly_member_summaries`:**
       - Sertakan `monthly_opname_impact`, `ytd_revenue`, `ytd_cogs`, `ytd_financing_margin`, `ytd_opname_impact`, `ytd_opex` dalam `upsertRow` (dengan retry fallback tanpa 6 kolom tersebut bila database melempar `isMissingColumnErr`).
       - Setelah `saved` berhasil diperoleh, simpan `snapshot.memberSummaries ?? (await calculateMonthlySnapshot(snapshot.fiscalYear, snapshot.periodMonth)).memberSummaries ?? []`:
         - Upsert dalam chunk ukuran **250 baris** (`onConflict: 'fiscal_year,period_month,member_id'`) dengan `monthly_closing_id: saved.id`.
         - Hapus baris basi untuk `(fiscal_year, period_month)` yang `member_id`-nya tidak lagi ada pada set terbaru (agar anggota `RESIGNED` bulan sebelumnya tidak tertinggal bila dilakukan re-save; gunakan `delete().eq('fiscal_year', ...).eq('period_month', ...)` jika kosong, atau `.not('member_id', 'in', ...)` / diff-delete per chunk ID yang aman terhadap mock builder).
         - Jika `monthly_member_summaries` belum dimigrasi (`isMissingTableOrSchemaErr`), tangkap dengan `console.warn` agar `monthly_closings` tetap tersimpan tanpa crash.
    5. **Soft Archive Cascade Refresh (`M+1..12`):**
       - Kecuali `options?.skipCascade === true`, ambil ulang `existing = await getMonthlyClosingsByYear(snapshot.fiscalYear)` dan filter semua bulan `K` dengan `period_month > M` berurutan naik (`M+1 .. 12`).
       - Untuk setiap arsip `K`: jalankan `const nextSnap = await calculateMonthlySnapshot(snapshot.fiscalYear, K.period_month);` lalu panggil `await saveMonthlyClosing({ snapshot: nextSnap, minutesNumber: K.minutes_number ?? undefined, meetingDate: K.meeting_date ?? undefined, attendees: K.attendees ?? undefined, evaluationNotes: K.evaluation_notes ?? undefined }, { skipCascade: true });` sehingga notulensi asli bulan `K` (`minutes_number`, `meeting_date`, `attendees`, `evaluation_notes`) tetap utuh!

    AVOID: Memanggil `insertAuditLog` atau menyentuh `public.audit_logs`, atau menimpa notulensi bulan `M+1..12` dengan string kosong/nilai bulan `M` saat cascade refresh.
    USE: `{ skipCascade: true }` pada iterasi internal cascade refresh agar bebas infinite recursion.
  </action>
  <verify>
    Pastikan `auditService` tidak lagi diimpor di `src/services/monthlyClosingService.ts` dan jalankan `npx tsc --noEmit`.
  </verify>
  <done>
    `saveMonthlyClosing` memvalidasi urutan bulan, tidak menulis ke `audit_logs`, melakukan batch upsert chunk-250 ke `monthly_member_summaries`, dan memperbarui arsip `M+1..12` secara berantai dengan mempertahankan notulensi masing-masing bulan.
  </done>
</task>

<task type="auto">
  <name>Update & Expand Unit Tests in src/services/monthlyClosingService.test.ts</name>
  <files>
    src/services/monthlyClosingService.test.ts
  </files>
  <action>
    Perbarui dan lengkapi suite pengujian `src/services/monthlyClosingService.test.ts` (yang sebelumnya menguji `mockInsertAuditLog` di baris 347-353) untuk menguji seluruh perilaku estafet Phase 98:

    Steps:
    1. Perbarui helper `createTableMock` agar juga mendukung method chain `delete`, `lt`, `gt`, `neq`, `not`, `maybeSingle`, dan mencatat payload upsert/delete per tabel.
    2. Ubah test `'upserts monthly closing archive...'` (baris 297-354) agar menegaskan **NO audit_logs write**: `expect(mockInsertAuditLog).not.toHaveBeenCalled()` dan `expect(mockFrom).not.toHaveBeenCalledWith('audit_logs')`, serta memverifikasi upsert ke `monthly_member_summaries` chunk-250.
    3. Tambahkan test case komprehensif baru untuk:
       - **Roll-Forward antar bulan (Okt -> Nov) & Januari reset YTD (`Des Y-1 -> Jan Y`)**: memastikan `openingCashBalance` & `opening_*` per anggota diambil dari `M-1`, `ytd_*` berakumulasi untuk Nov dan reset ke mutasi Jan untuk bulan 1.
       - **Legacy pre-Phase-98 fallback**: saat `M-1` ada di `monthly_closings` dengan `ytd_net_shu > 0` namun 6 kolom YTD = `0` dan 0 baris di `monthly_member_summaries`, fungsi fallback ke kalkulasi historis tanpa menolkan saldo anggota/YTD.
       - **Siklus `RESIGNED` kliring (`process_instant_payoff_clearance`)**: anggota keluar di bulan Nov tanpa baris withdrawal `deposit_transactions` tetap tercatat di Nov dengan mutasi keluar ter-sintesis & `closing_savings_total = 0`, lalu hilang pada bulan Des (`M+1`).
       - **Pinjaman `TOPUP_COMPENSATION` & `paid_off` historis + `store_credit_payments` lintas bulan**: memverifikasi `opening_loan + new_loan - paid_loan === closing_loan === totalLoanReceivable` tanpa menggandakan margin SHU, serta resolusi `sale_id` penjualan bulan lama via `fetchInChunks`.
       - **Validasi Urutan Bulan**: mengesahkan Maret saat Januari ada tetapi Februari belum disahkan -> melempar pesan tepat `"Harap sahkan Rekap Akhir Bulan Februari terlebih dahulu agar estafet saldo awal berurutan."`.
       - **Soft Archive Cascade Refresh**: memperbarui November ketika Desember sudah disahkan -> memperbarui angka saldo/YTD Desember sambil menjaga `minutes_number`, `meeting_date`, `attendees`, `evaluation_notes` milik Desember tetap utuh.

    AVOID: Membiarkan assertion lama `expect(mockInsertAuditLog).toHaveBeenCalledWith(...)` tersisa karena sekarang `saveMonthlyClosing` dilarang menulis `audit_logs`.
    USE: Assertion eksplisit `not.toHaveBeenCalled()` untuk `auditService` dan verifikasi exact numerical reconciliation invariants.
  </action>
  <verify>
    Jalankan `npx vitest run src/services/monthlyClosingService.test.ts` — seluruh test case wajib PASS (0 failed, 0 skipped).
  </verify>
  <done>
    Semua unit test di `src/services/monthlyClosingService.test.ts` lulus 100%, membuktikan roll-forward, legacy fallback, kliring anggota keluar, TOPUP_COMPENSATION, validasi urutan bulan, cascade refresh, dan 0 penulisan `audit_logs`.
  </done>
</task>

## Must-Haves
- [ ] `calculateMonthlySnapshot` mengembalikan `memberSummaries` dan `rollForwardSource` dengan rekonsiliasi 100% terhadap total neraca & SHU Halaman 1.
- [ ] `saveMonthlyClosing` memvalidasi urutan bulan, menyimpan `monthly_member_summaries` dalam chunk 250, menjalankan Soft Archive Cascade Refresh `M+1..12`, dan tidak menulis ke `public.audit_logs`.
- [ ] `src/services/monthlyClosingService.test.ts` lulus 100% termasuk seluruh skenario edge case.

## Success Criteria
- [ ] `npx tsc --noEmit` exit code 0.
- [ ] `npx vitest run src/services/monthlyClosingService.test.ts` exit code 0 dengan seluruh skenario lulus.
