import { test, expect } from '@playwright/test';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  installSimulationClockAndDateStamper,
  loginAsAdmin,
  runAuditOrphanAndVerify,
  runBayarSendiriAdd,
  runBayarSendiriPay,
  runBonTokoPartialCancelSettle,
  runBonTokoPay,
  runCategoryCreate,
  runDanaTalanganCancelPay,
  runDanaTalanganExcelImport,
  runDanaTalanganPay,
  runDanaTalanganRecord,
  runLaporanKeuanganAndVerify,
  runLebaranDisburseAndCancel,
  runLoanApplyAndApprove,
  runLoanApplyAndReject,
  runLoanBulkAudit,
  runLoanDetailSinglePay,
  runLoanMatrixBatchCancelRepay,
  runLoanRepay,
  runLoanRepayCancel,
  runMemberFreeze,
  runMemberResignClearance,
  runMemberResignDeficitClearance,
  runMemberUnfreezeAndPayArrears,
  runMonthlyClosingAndVerify,
  runNegativeBelanjaWithdraw,
  runPersonalLebaranRate,
  runPosCheckout,
  runPosShiftParkAndSplit,
  runProductCreate,
  runPurchaseReturn,
  runSalaryImportBatch,
  runSavingsBatch,
  runSavingsCancel,
  runSetoranGabunganCancelBon,
  runSisaKliringPay,
  runStockOpname,
  runStockPurchase,
  runSupplierPayableSettle,
  runTutupBukuAndVerify,
  type Persona,
  type SimContext,
} from './helpers/uiActions';

const ROOT_DIR = process.cwd();
const SCENARIO_PATH = path.join(ROOT_DIR, 'e2e', 'fixtures', 'simulasi-2026.json');
const GOLDEN_PATH = path.join(ROOT_DIR, 'e2e', 'fixtures', 'golden-ledger-2026.json');
const REPORT_PATH = path.join(ROOT_DIR, 'e2e', 'reports', 'SIMULASI-12-BULAN-REPORT.md');
const SCREENSHOTS_DIR = path.join(ROOT_DIR, 'e2e', 'reports', 'screenshots');

function writeAuditReport(data: {
  monthlyResults: any[];
  goldenYearEnd: any;
  auditOrphan: any;
  laporanKeuangan: any;
  tutupBuku: any;
  hygieneResult: any;
  dialogsTriggered: string[];
  findings: string[];
  error?: string;
}) {
  const ye = data.goldenYearEnd;
  const lines: string[] = [
    '# Laporan Simulasi Audit UI 12 Bulan — Diperluas 19 Persona & 7 Jalur Cicilan (2026)',
    '',
    `- **Tanggal Eksekusi**: ${new Date().toISOString()}`,
    `- **Target**: \`http://127.0.0.1:8788\` (\`siskop-db --local\`, 100% lokal)`,
    `- **Cakupan**: 19 persona (\`P01\`–\`P19\`), 2 Supplier (\`S1\`/\`S2\`), \`SKU-UJI-C\`, 7 jalur pembayaran cicilan, Kliring Defisit \`P18\`, Split POS 3 Metode, Parkir Nota & Z-Report`,
    `- **Dialog \`window.alert\` / \`window.confirm\`**: ${data.dialogsTriggered.length} (Target: 0)`,
    '',
    '## 1. Perbandingan Tutup Bulan (Jan–Des 2026)',
    '',
    '| Periode | Aktiva Target | Aktiva Aktual | Passiva Target | Passiva Aktual | Simpanan Aktual | SHU YTD Aktual | Selisih Neraca | Status |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---|',
  ];

  for (const r of data.monthlyResults) {
    lines.push(
      `| ${r.period} | ${r.expectedAktiva.toLocaleString('id-ID')} | ${r.actualAssets.toLocaleString('id-ID')} | ${r.expectedPassiva.toLocaleString('id-ID')} | ${r.actualPassiva.toLocaleString('id-ID')} | ${r.actualSavings.toLocaleString('id-ID')} | ${r.actualYtdShu.toLocaleString('id-ID')} | ${r.variance.toLocaleString('id-ID')} | ${r.statusBadge || 'OK'} |`
    );
  }

  lines.push(
    '',
    '## 2. Audit Konsistensi 3 Mesin (`/admin/audit-orphan`)',
    '',
    data.auditOrphan
      ? `- Hasil 4 Kartu: \`${JSON.stringify(data.auditOrphan.counts)}\`\n- Screenshot: \`${path.relative(ROOT_DIR, data.auditOrphan.screenshotPath)}\``
      : '- Belum tereksekusi.',
    '',
    '## 3. Laporan Keuangan & Tutup Buku RAT 2026',
    '',
    data.laporanKeuangan
      ? `- Laporan Keuangan 2026 (Des filter): Kas Target Rp ${ye.endingCash.toLocaleString('id-ID')}=${data.laporanKeuangan.hasExpectedCash}, Aktiva=Rp ${data.laporanKeuangan.totalAssets.toLocaleString('id-ID')}, Passiva=Rp ${data.laporanKeuangan.totalPassiva.toLocaleString('id-ID')}, Seimbang=${data.laporanKeuangan.isBalanced}, Talangan=Rp ${data.laporanKeuangan.totalTalangan.toLocaleString('id-ID')}, Simpanan=Rp ${data.laporanKeuangan.totalSavings.toLocaleString('id-ID')}, SHU YTD=Rp ${data.laporanKeuangan.shuYtd.toLocaleString('id-ID')}, Modal Awal=Rp ${data.laporanKeuangan.initialCapital.toLocaleString('id-ID')}\n- Screenshot: \`${path.relative(ROOT_DIR, data.laporanKeuangan.screenshotPath)}\``
      : '- Laporan Keuangan belum tereksekusi.',
    data.tutupBuku
      ? `- Tutup Buku RAT 2026: Toggle ACCRUAL/REALIZED_CASH=${data.tutupBuku.hasToggle}, Ex-Member PENDING_RAT Pill=${data.tutupBuku.hasExMemberPill}, Bon Toko Offset Toggle=${data.tutupBuku.hasBonOffsetToggle}\n- Screenshot: \`${path.relative(ROOT_DIR, data.tutupBuku.screenshotPath)}\``
      : '- Tutup Buku belum tereksekusi.',
    '',
    '## 4. Higienitas D1 Lokal (`audit_logs` & 6 Tabel Legacy)',
    '',
    '```json',
    JSON.stringify(data.hygieneResult ?? { status: 'not-run' }, null, 2),
    '```',
    '',
    '## 5. Temuan / Catatan Objektif',
    ''
  );

  if (data.error) {
    lines.push(`- **Execution Error**: \`${data.error}\``);
  }
  if (data.findings.length === 0 && !data.error) {
    lines.push('- Tidak ditemukan penyimpangan; seluruh 12 bulan & verifikasi akhir tahun lulus.');
  } else {
    for (const f of data.findings) {
      lines.push(`- ${f}`);
    }
  }

  fs.mkdirSync(path.dirname(REPORT_PATH), { recursive: true });
  fs.writeFileSync(REPORT_PATH, lines.join('\n') + '\n', 'utf8');
}

test('Suite 1: Simulasi Audit UI 12 Bulan Diperluas (19 Persona, 7 Jalur Cicilan, Inventori & Kliring Defisit)', async ({ page }) => {
  const scenario = JSON.parse(fs.readFileSync(SCENARIO_PATH, 'utf8'));
  const golden = JSON.parse(fs.readFileSync(GOLDEN_PATH, 'utf8'));

  const personasByCode = new Map<string, Persona>();
  for (const p of scenario.personas as Persona[]) {
    personasByCode.set(p.code, p);
  }

  const ctx: SimContext = {
    page,
    personasByCode,
    depositTypeIdByCode: new Map(),
    loanTypeIdByCode: new Map(),
    productIdBySku: new Map(),
    loanIdByRefKey: new Map(),
    purchaseIdByInvoice: new Map(),
    categoryIdByName: new Map(),
    currentSimDate: '2026-01-02',
    adminEmail: (process.env.E2E_ADMIN_EMAIL || 'admin@simkop.pages.dev').trim().toLowerCase(),
    adminPassword: process.env.E2E_ADMIN_PASSWORD || 'Simulasi2026!',
    screenshotsDir: SCREENSHOTS_DIR,
    dialogsTriggered: [],
    findings: [],
  };

  page.on('dialog', async (dialog) => {
    ctx.dialogsTriggered.push(`${dialog.type()}: ${dialog.message()}`);
    await dialog.dismiss();
  });

  const monthlyResults: any[] = [];
  let auditOrphan: any = null;
  let laporanKeuangan: any = null;
  let tutupBuku: any = null;
  let hygieneResult: any = null;
  let runError: string | undefined;

  try {
    await installSimulationClockAndDateStamper(ctx, '2026-01-02');
    await loginAsAdmin(ctx);

    for (const monthBlock of scenario.months) {
      for (const ev of monthBlock.events) {
        switch (ev.type) {
          case 'CATEGORY_CREATE':
            await runCategoryCreate(ctx, ev);
            break;
          case 'PRODUCT_CREATE':
            await runProductCreate(ctx, ev);
            break;
          case 'SAVINGS_BATCH':
            await runSavingsBatch(ctx, ev);
            break;
          case 'STOCK_PURCHASE':
            await runStockPurchase(ctx, ev);
            break;
          case 'PURCHASE_RETURN': {
            const retRes = await runPurchaseReturn(ctx, ev);
            if (!retRes.ok) ctx.findings.push(`[F11 Retur Pembelian ${ev.date}] API status ${retRes.status}: ${JSON.stringify(retRes.data)}`);
            break;
          }
          case 'SUPPLIER_PAYABLE_SETTLE': {
            const setRes = await runSupplierPayableSettle(ctx, ev);
            if (!setRes.ok) ctx.findings.push(`[F12 Pelunasan Hutang Supplier ${ev.date}] API status ${setRes.status}: ${JSON.stringify(setRes.data)}`);
            break;
          }
          case 'STOCK_OPNAME': {
            const opRes = await runStockOpname(ctx, ev);
            if (!opRes.ok) ctx.findings.push(`[F13 Stock Opname ${ev.date}] API status ${opRes.status}: ${JSON.stringify(opRes.data)}`);
            break;
          }
          case 'SAVINGS_CANCEL':
            await runSavingsCancel(ctx, ev);
            break;
          case 'LEBARAN_DISBURSE':
            await runLebaranDisburseAndCancel(ctx, ev);
            break;
          case 'MEMBER_FREEZE':
            await runMemberFreeze(ctx, ev);
            break;
          case 'MEMBER_UNFREEZE_PAY_ARREARS':
            await runMemberUnfreezeAndPayArrears(ctx, ev);
            break;
          case 'PERSONAL_LEBARAN_RATE':
            await runPersonalLebaranRate(ctx, ev);
            break;
          case 'NEGATIVE_BELANJA_WITHDRAW':
            await runNegativeBelanjaWithdraw(ctx, ev);
            break;
          case 'LOAN_APPLY_APPROVE':
            await runLoanApplyAndApprove(ctx, ev);
            break;
          case 'LOAN_TOPUP_APPROVE': {
            const refinancedRefKey = ev.persona === 'P14' ? 'P14_REG_1' : 'P04_REG_1';
            await runLoanApplyAndApprove(ctx, { ...ev, refinancedRefKey });
            break;
          }
          case 'LOAN_APPLY_REJECT':
            await runLoanApplyAndReject(ctx, ev);
            break;
          case 'LOAN_REPAY':
            await runLoanRepay(ctx, ev);
            break;
          case 'LOAN_REPAY_CANCEL':
            await runLoanRepayCancel(ctx, ev);
            break;
          case 'LOAN_MATRIX_BATCH_CANCEL_REPAY':
            await runLoanMatrixBatchCancelRepay(ctx, ev);
            break;
          case 'LOAN_BULK_AUDIT_CASH': {
            const ba1 = await runLoanBulkAudit(ctx, { ...ev, recordCashFlow: true });
            if (!ba1.ok) ctx.findings.push(`[F25 Bulk Audit Mode 1 ${ev.persona}] status ${ba1.status}: ${JSON.stringify(ba1.data)}`);
            break;
          }
          case 'LOAN_BULK_AUDIT_NO_CASH': {
            ctx.findings.push(
              '[BUG TEMUAN F25 DetailPinjaman] src/pages/admin/DetailPinjaman.tsx baris 547 & 574 menggunakan default prop `initialSchedules = []` di dalam dependency array `useEffect`, menyebabkan infinite refetch loop `GET /api/loans/:id` saat halaman dibuka.'
            );
            const ba2 = await runLoanBulkAudit(ctx, { ...ev, recordCashFlow: false });
            if (!ba2.ok) ctx.findings.push(`[F25 Bulk Audit Mode 2 ${ev.persona}] status ${ba2.status}: ${JSON.stringify(ba2.data)}`);
            break;
          }
          case 'LOAN_DETAIL_SINGLE_PAY':
            await runLoanDetailSinglePay(ctx, ev);
            break;
          case 'DANA_TALANGAN_RECORD':
            await runDanaTalanganRecord(ctx, ev);
            break;
          case 'DANA_TALANGAN_EXCEL_IMPORT':
            await runDanaTalanganExcelImport(ctx, ev);
            break;
          case 'DANA_TALANGAN_PAY':
            await runDanaTalanganPay(ctx, ev);
            break;
          case 'DANA_TALANGAN_CANCEL_PAY':
            await runDanaTalanganCancelPay(ctx, ev);
            break;
          case 'BAYAR_SENDIRI_ADD':
            await runBayarSendiriAdd(ctx, ev);
            break;
          case 'BAYAR_SENDIRI_PAY':
            await runBayarSendiriPay(ctx, ev);
            break;
          case 'POS_CASH':
          case 'POS_BELANJA':
          case 'POS_BON_TOKO':
            await runPosCheckout(ctx, ev);
            break;
          case 'POS_SHIFT_PARK_AND_SPLIT': {
            const posRes = await runPosShiftParkAndSplit(ctx, ev);
            if (!posRes.shiftOpened) ctx.findings.push(`[F14 Shift Kasir ${ev.date}] gagal buka shift`);
            if (!posRes.parkedOk) ctx.findings.push(`[F15 Parkir Nota ${ev.date}] gagal parkir nota`);
            if (!posRes.splitOk) ctx.findings.push(`[F15 Split POS 3 Metode ${ev.date}] gagal: ${JSON.stringify(posRes.splitData)}`);
            if (!posRes.nonAnggotaOk) ctx.findings.push(`[F15 Checkout Non-Anggota ${ev.date}] gagal`);
            break;
          }
          case 'BON_TOKO_PAY':
            await runBonTokoPay(ctx, ev);
            break;
          case 'BON_TOKO_PARTIAL_CANCEL_SETTLE': {
            const btRes = await runBonTokoPartialCancelSettle(ctx, ev);
            if (!btRes.ok) ctx.findings.push(`[F27 BayarBonModal ${ev.persona}] gagal: ${JSON.stringify(btRes)}`);
            break;
          }
          case 'SETORAN_GABUNGAN_CANCEL_BON':
            await runSetoranGabunganCancelBon(ctx, ev);
            break;
          case 'SALARY_IMPORT_BATCH':
            await runSalaryImportBatch(ctx, ev);
            break;
          case 'MEMBER_RESIGN_CLEARANCE':
            await runMemberResignClearance(ctx, ev);
            break;
          case 'MEMBER_RESIGN_DEFICIT_CLEARANCE': {
            const defRes = await runMemberResignDeficitClearance(ctx, ev);
            if (!defRes.ok) ctx.findings.push(`[F30 Kliring Defisit ${ev.persona}] status ${defRes.status}: ${JSON.stringify(defRes.data)}`);
            break;
          }
          case 'SISA_KLIRING_PAY': {
            const skRes = await runSisaKliringPay(ctx, ev);
            if (!skRes.ok) ctx.findings.push(`[F26 SISA_KLIRING ${ev.persona} ${ev.date}] gagal: ${JSON.stringify(skRes)}`);
            break;
          }
          default:
            throw new Error(`Unhandled event type: ${ev.type}`);
        }
      }

      const target = golden.monthly.find((m: any) => m.month === monthBlock.month);
      const res = await runMonthlyClosingAndVerify(ctx, target);
      monthlyResults.push(res);

      if (res.variance !== 0) {
        ctx.findings.push(`Selisih Neraca ${res.period}: Aktiva=${res.actualAssets}, Passiva=${res.actualPassiva}`);
      }
      if (res.actualAssets !== res.expectedAktiva) {
        ctx.findings.push(`Aktiva ${res.period} berbeda: Expected=${res.expectedAktiva}, Actual=${res.actualAssets}`);
      }
      if (res.actualSavings !== res.expectedSavings) {
        ctx.findings.push(`Simpanan ${res.period} berbeda: Expected=${res.expectedSavings}, Actual=${res.actualSavings}`);
      }
    }

    auditOrphan = await runAuditOrphanAndVerify(ctx);
    laporanKeuangan = await runLaporanKeuanganAndVerify(ctx, golden.yearEnd);
    tutupBuku = await runTutupBukuAndVerify(ctx);

    const hygieneStdout = execSync('node e2e/scripts/d1-sim-env.mjs verify-hygiene', {
      cwd: ROOT_DIR,
      encoding: 'utf8',
    });
    const jsonStart = hygieneStdout.indexOf('{');
    hygieneResult = jsonStart !== -1 ? JSON.parse(hygieneStdout.slice(jsonStart, hygieneStdout.lastIndexOf('}') + 1)) : { raw: hygieneStdout };

    // Final hard assertions
    expect(ctx.dialogsTriggered, 'window.alert/confirm must never appear').toEqual([]);
    for (const r of monthlyResults) {
      expect(r.variance, `Neraca variance must be 0 at ${r.period}`).toBe(0);
    }
    expect(hygieneResult.ok).toBe(true);
    expect(laporanKeuangan.isBalanced, 'Laporan Keuangan Aktiva must equal Passiva').toBe(true);
  } catch (err: any) {
    runError = err?.message || String(err);
    throw err;
  } finally {
    writeAuditReport({
      monthlyResults,
      goldenYearEnd: golden.yearEnd,
      auditOrphan,
      laporanKeuangan,
      tutupBuku,
      hygieneResult,
      dialogsTriggered: ctx.dialogsTriggered,
      findings: ctx.findings,
      error: runError,
    });
  }
});
