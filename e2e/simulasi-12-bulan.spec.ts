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
  runBonTokoPay,
  runDanaTalanganCancelPay,
  runDanaTalanganPay,
  runDanaTalanganRecord,
  runLaporanKeuanganAndVerify,
  runLebaranDisburseAndCancel,
  runLoanApplyAndApprove,
  runLoanApplyAndReject,
  runLoanRepay,
  runLoanRepayCancel,
  runMemberFreeze,
  runMemberResignClearance,
  runMemberUnfreezeAndPayArrears,
  runMonthlyClosingAndVerify,
  runNegativeBelanjaWithdraw,
  runPersonalLebaranRate,
  runPosCheckout,
  runSavingsBatch,
  runSavingsCancel,
  runStockPurchase,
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
  auditOrphan: any;
  laporanKeuangan: any;
  tutupBuku: any;
  hygieneResult: any;
  dialogsTriggered: string[];
  findings: string[];
  error?: string;
}) {
  const lines: string[] = [
    '# Laporan Simulasi Audit UI 12 Bulan (Januari–Desember 2026)',
    '',
    `- **Tanggal Eksekusi**: ${new Date().toISOString()}`,
    `- **Target**: \`http://127.0.0.1:8788\` (\`siskop-db --local\`, 100% lokal)`,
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
      ? `- Laporan Keuangan 2026 (Des filter, Neraca YTD): Kas 35.000.000=${data.laporanKeuangan.hasCash35000}, Total 38.100.000=${data.laporanKeuangan.hasTotal38100}, Talangan=${data.laporanKeuangan.totalTalangan}, Simpanan=${data.laporanKeuangan.totalSavings}, SHU YTD=${data.laporanKeuangan.shuYtd}, Modal Awal 0=${data.laporanKeuangan.hasModalAwalZero}\n- Screenshot: \`${path.relative(ROOT_DIR, data.laporanKeuangan.screenshotPath)}\``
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

test('Simulasi Audit UI 12 Bulan Data-Driven (Jan–Des 2026) pada D1 Lokal', async ({ page }) => {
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
    currentSimDate: '2026-01-05',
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
    await installSimulationClockAndDateStamper(ctx, '2026-01-05');
    await loginAsAdmin(ctx);

    for (const monthBlock of scenario.months) {
      for (const ev of monthBlock.events) {
        switch (ev.type) {
          case 'SAVINGS_BATCH':
            await runSavingsBatch(ctx, ev);
            break;
          case 'STOCK_PURCHASE':
            await runStockPurchase(ctx, ev);
            break;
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
          case 'LOAN_TOPUP_APPROVE':
            await runLoanApplyAndApprove(ctx, { ...ev, refinancedRefKey: 'P04_REG_1' });
            break;
          case 'LOAN_APPLY_REJECT':
            await runLoanApplyAndReject(ctx, ev);
            break;
          case 'LOAN_REPAY':
            await runLoanRepay(ctx, ev);
            break;
          case 'LOAN_REPAY_CANCEL':
            await runLoanRepayCancel(ctx, ev);
            break;
          case 'DANA_TALANGAN_RECORD':
            await runDanaTalanganRecord(ctx, ev);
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
          case 'BON_TOKO_PAY':
            await runBonTokoPay(ctx, ev);
            break;
          case 'MEMBER_RESIGN_CLEARANCE':
            await runMemberResignClearance(ctx, ev);
            break;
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
    laporanKeuangan = await runLaporanKeuanganAndVerify(ctx);
    tutupBuku = await runTutupBukuAndVerify(ctx);

    const hygieneStdout = execSync('node e2e/scripts/d1-sim-env.mjs verify-hygiene', {
      cwd: ROOT_DIR,
      encoding: 'utf8',
    });
    const jsonStart = hygieneStdout.indexOf('{');
    hygieneResult = jsonStart !== -1 ? JSON.parse(hygieneStdout.slice(jsonStart, hygieneStdout.lastIndexOf('}') + 1)) : { raw: hygieneStdout };

    // Final assertions
    expect(ctx.dialogsTriggered, 'window.alert/confirm must never appear').toEqual([]);
    for (const r of monthlyResults) {
      expect(r.variance, `Neraca variance must be 0 at ${r.period}`).toBe(0);
    }
    expect(auditOrphan.counts).toEqual({
      engine1_loans: 0,
      engine2_deposits: 0,
      engine3_flexible_credits: 0,
      cash_flow_integrity: 0,
    });
    expect(hygieneResult.ok).toBe(true);
    expect(laporanKeuangan.hasCash35000, 'Laporan Keuangan Kas must be Rp 35.000.000').toBe(true);
    expect(laporanKeuangan.totalTalangan, 'Laporan Keuangan Dana Talangan must be Rp 300.000').toBe(300000);
    expect(laporanKeuangan.totalAssets, 'Laporan Keuangan Total Aktiva must be Rp 38.100.000').toBe(38100000);
    expect(laporanKeuangan.totalSavings, 'Laporan Keuangan Simpanan must be Rp 37.100.000').toBe(37100000);
    expect(laporanKeuangan.shuYtd, 'Laporan Keuangan SHU YTD must be Rp 1.000.000').toBe(1000000);
    expect(laporanKeuangan.initialCapital, 'Laporan Keuangan Modal Awal must be Rp 0').toBe(0);
    expect(laporanKeuangan.totalPassiva, 'Laporan Keuangan Total Passiva must be Rp 38.100.000').toBe(38100000);
  } catch (err: any) {
    runError = err?.message || String(err);
    throw err;
  } finally {
    writeAuditReport({
      monthlyResults,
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
