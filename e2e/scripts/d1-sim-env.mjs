#!/usr/bin/env node
/**
 * Safe Local D1 Isolation Utility for 12-Month UI Simulation
 * Strictly targets local `.wrangler/state/v3/d1` (`siskop-db --local`) ONLY.
 *
 * Subcommands:
 *   backup [--force]   Copy .wrangler/state/v3/d1 -> .wrangler/state/v3/d1-backup-simulasi
 *   reset-tx           Clear transaction/snapshot tables, keep master, seed SKU-UJI-A/B & 0% loan types
 *   restore            Restore .wrangler/state/v3/d1-backup-simulasi -> .wrangler/state/v3/d1
 *   verify-hygiene     Verify delta === 0 for audit_logs and 6 legacy tables vs baseline
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';

const ROOT_DIR = process.cwd();
const D1_DIR = path.join(ROOT_DIR, '.wrangler', 'state', 'v3', 'd1');
const BACKUP_DIR = path.join(ROOT_DIR, '.wrangler', 'state', 'v3', 'd1-backup-simulasi');
const HYGIENE_FILE = path.join(ROOT_DIR, 'e2e', 'fixtures', '.hygiene-baseline.json');

const LEGACY_AND_AUDIT_TABLES = [
  'audit_logs',
  'deposit_transactions',
  'loan_schedules',
  'loan_repayments',
  'store_credit_payments',
  'failed_debits',
  'failed_debit_transactions',
];

const TRANSACTION_TABLES_TO_CLEAR = [
  'sale_items',
  'sales',
  'stock_movements',
  'purchase_return_items',
  'purchase_returns',
  'purchase_items',
  'purchases',
  'stock_opname_adjustments',
  'stock_opname_tasks',
  'stock_opname_cycles',
  'cashier_shifts',
  'parked_notes',
  'cash_flow',
  'loans',
  'member_deposits',
  'flexible_credits',
  'lebaran_disbursement_items',
  'lebaran_disbursement_cycles',
  'member_clearance_logs',
  'member_settlements',
  'member_lebaran_rates',
  'savings_rate_tiers',
  'store_credit_schedules',
  'store_credit_installment_plans',
  'shu_member_distributions',
  'fiscal_year_closings',
  'monthly_member_summaries',
  'monthly_closings',
  'fiscal_monthly_summaries',
  'prior_year_adjustments',
  'dashboard_metrics',
  'rat_shu_settings',
];

if (process.argv.some((arg) => arg.includes('--remote'))) {
  console.error('[BLOCKED] --remote is strictly forbidden in simulation scripts.');
  process.exit(1);
}

function hashPbkdf2Sha256(password) {
  const salt = crypto.randomBytes(16);
  const derived = crypto.pbkdf2Sync(password, salt, 100_000, 32, 'sha256');
  return `pbkdf2_sha256$100000$${salt.toString('hex')}$${derived.toString('hex')}`;
}

function execLocalD1Json(sql) {
  const tmpFile = path.join(os.tmpdir(), `siskop-sim-${Date.now()}-${Math.random().toString(16).slice(2)}.sql`);
  fs.writeFileSync(tmpFile, sql, 'utf8');
  try {
    const stdout = execSync(
      `npx wrangler d1 execute siskop-db --local --json --file "${tmpFile}"`,
      { cwd: ROOT_DIR, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
    );
    const jsonStart = stdout.indexOf('[');
    if (jsonStart === -1) {
      throw new Error(`Unexpected wrangler output:\n${stdout}`);
    }
    return JSON.parse(stdout.slice(jsonStart));
  } finally {
    if (fs.existsSync(tmpFile)) {
      fs.unlinkSync(tmpFile);
    }
  }
}

function getExistingTables() {
  const res = execLocalD1Json("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name;");
  return new Set((res[0]?.results ?? []).map((r) => String(r.name)));
}

function readHygieneCounts(existingTables) {
  const counts = {};
  const stmts = [];
  const queried = [];
  for (const tbl of LEGACY_AND_AUDIT_TABLES) {
    if (existingTables.has(tbl)) {
      stmts.push(`SELECT COUNT(*) AS cnt FROM ${tbl};`);
      queried.push(tbl);
    } else {
      counts[tbl] = 0;
    }
  }
  if (stmts.length > 0) {
    const res = execLocalD1Json(stmts.join('\n'));
    queried.forEach((tbl, idx) => {
      counts[tbl] = Number(res[idx]?.results?.[0]?.cnt ?? 0);
    });
  }
  return counts;
}

function cmdBackup(force) {
  if (!fs.existsSync(D1_DIR)) {
    console.error(`[ERROR] Local D1 directory not found: ${D1_DIR}`);
    process.exit(1);
  }
  if (fs.existsSync(BACKUP_DIR) && !force) {
    console.log(`[OK] Backup already exists at ${BACKUP_DIR} (use --force to overwrite).`);
    return;
  }
  if (fs.existsSync(BACKUP_DIR)) {
    fs.rmSync(BACKUP_DIR, { recursive: true, force: true });
  }
  fs.cpSync(D1_DIR, BACKUP_DIR, { recursive: true });
  console.log(`[OK] Local D1 backed up safely to ${BACKUP_DIR}`);
}

function cmdRestore() {
  if (!fs.existsSync(BACKUP_DIR)) {
    console.error(`[ERROR] Backup directory not found: ${BACKUP_DIR}`);
    process.exit(1);
  }
  if (fs.existsSync(D1_DIR)) {
    fs.rmSync(D1_DIR, { recursive: true, force: true });
  }
  fs.cpSync(BACKUP_DIR, D1_DIR, { recursive: true });
  console.log(`[OK] Local D1 restored from ${BACKUP_DIR}`);
}

function cmdResetTx() {
  if (!fs.existsSync(BACKUP_DIR)) {
    console.error(
      `[BLOCKED] Backup not found at ${BACKUP_DIR}. Run "npm run sim:backup-d1" first!`
    );
    process.exit(1);
  }

  // Always restore cleanly from backup before resetting transactions so anggota/master start fresh
  cmdRestore();

  const existingTables = getExistingTables();
  const nowIso = new Date().toISOString();
  const sqlLines = ['PRAGMA foreign_keys = OFF;'];

  for (const tbl of TRANSACTION_TABLES_TO_CLEAR) {
    if (existingTables.has(tbl)) {
      sqlLines.push(`DELETE FROM ${tbl};`);
    }
  }

  // Clean Suite 1 & Suite 2 test artifacts so repeated runs stay strictly idempotent
  if (existingTables.has('user_restrictions')) {
    sqlLines.push(`
      DELETE FROM user_restrictions
      WHERE user_id IN (SELECT id FROM users WHERE LOWER(email) = 'operator.uji@siskop.local');
    `);
  }
  sqlLines.push(`DELETE FROM users WHERE LOWER(email) = 'operator.uji@siskop.local';`);
  sqlLines.push(`DELETE FROM anggota WHERE nrp IN ('99010020', '99010021', '99010022') OR nomor_referensi IN ('9920', '9921', '9922');`);
  sqlLines.push(`DELETE FROM deposit_types WHERE UPPER(code) = 'SUKARELA_UJI';`);
  sqlLines.push(`DELETE FROM products WHERE sku IN ('SKU-UJI-A', 'SKU-UJI-B', 'SKU-UJI-C');`);
  if (existingTables.has('product_categories')) {
    sqlLines.push(`DELETE FROM product_categories WHERE UPPER(name) = 'SEMBAKO-UJI' OR id = 'cat-sim-sembako-uji';`);
  }
  if (existingTables.has('suppliers')) {
    sqlLines.push(`DELETE FROM suppliers WHERE id IN ('sup-sim-s1', 'sup-sim-s2') OR name LIKE 'Supplier Uji%';`);
  }

  // Zero out existing product stock so ending inventory in Neraca is purely from simulation
  sqlLines.push(`UPDATE products SET stock = 0, updated_at = '${nowIso}';`);

  // Upsert 2 simulation test products: SKU-UJI-A & SKU-UJI-B (SKU-UJI-C is created via UI in Suite 1)
  sqlLines.push(`
    INSERT INTO products (id, sku, name, category_id, unit, buy_price, sell_price, stock, min_stock_alert, is_active, created_at, updated_at)
    VALUES
      ('prod-sim-sku-uji-a', 'SKU-UJI-A', 'Beras Premium Uji 5Kg', NULL, 'sak', 60000, 80000, 0, 5, 1, '${nowIso}', '${nowIso}'),
      ('prod-sim-sku-uji-b', 'SKU-UJI-B', 'Minyak Goreng Uji 2L', NULL, 'pch', 30000, 40000, 0, 5, 1, '${nowIso}', '${nowIso}');
  `);

  // Seed 2 deterministic test suppliers: S1 (Tunai) and S2 (Kredit)
  if (existingTables.has('suppliers')) {
    sqlLines.push(`
      INSERT INTO suppliers (id, name, phone, address, created_at)
      VALUES
        ('sup-sim-s1', 'Supplier Uji S1 (Tunai)', '081200000001', 'Jl. Uji Tunai No. 1', '${nowIso}'),
        ('sup-sim-s2', 'Supplier Uji S2 (Kredit)', '081200000002', 'Jl. Uji Kredit No. 2', '${nowIso}');
    `);
  }

  // Seed deterministic P01-P19 simulation personas when not already present in local D1
  const simPersonas = [
    { id: '9f9d301b-b1f1-45f2-8c82-1ed3d2c2dd02', ref: '1893', nrp: '78020830', nama: 'TOTOK SUSANTO, S.E.', satker: 'BA SAT LANTAS', thp: 5779000, lain: 0 },
    { id: 'ef7d66fe-aeec-4132-9831-0ee480678db4', ref: '1249', nrp: '78030091', nama: 'ANDRIES PARJOKO PUTRO', satker: 'BA SAT LANTAS', thp: 6369000, lain: 200000 },
    { id: '38ec2d14-0390-4047-9b26-a42dc8ad773f', ref: '1058', nrp: '78050597', nama: 'SUMARLAN', satker: 'BA SAT LANTAS', thp: 5756200, lain: 200000 },
    { id: 'cffd2416-80cc-4b6e-9604-cb087c3a32d2', ref: '589', nrp: '79071340', nama: 'SUPADMONO', satker: 'BA SAT LANTAS', thp: 6243200, lain: 1063400 },
    { id: '7b04e03b-0acb-4378-9344-c05d61b7e2cf', ref: '1387', nrp: '83110131', nama: 'ERVAN DEDY SETYAWAN, S.H.', satker: 'BA SAT RESKRIM', thp: 6123600, lain: 200000 },
    { id: '1390680d-4630-4498-afce-15e613ef3732', ref: '1246', nrp: '84030456', nama: 'TRIYANA ANDI KHRISNAWAN, S.H.', satker: 'BA SAT RESKRIM', thp: 5755300, lain: 330000 },
    { id: '4d9d958a-b973-4267-9434-8ebd540d8c1e', ref: '1216', nrp: '84041176', nama: 'GATOT SUSILO, S.H.', satker: 'BA SAT RESKRIM', thp: 5600000, lain: 0 },
    { id: 'sim-p08-id-000000000008', ref: '1908', nrp: '85010008', nama: 'BUDI SANTOSO UJI P08', satker: 'BA SAT RESKRIM', thp: 5800000, lain: 0 },
    { id: 'sim-p09-id-000000000009', ref: '1909', nrp: '85010009', nama: 'AGUS PRASETYO UJI P09', satker: 'BA POLSEK NGRAMBE', thp: 5800000, lain: 0 },
    { id: 'sim-p10-id-000000000010', ref: '1910', nrp: '85010010', nama: 'HENDRA WIJAYA UJI P10', satker: 'BA POLSEK NGRAMBE', thp: 5800000, lain: 0 },
    { id: 'sim-p11-id-000000000011', ref: '1911', nrp: '85010011', nama: 'DEDI KURNIAWAN UJI P11', satker: 'BA POLSEK NGRAMBE', thp: 5800000, lain: 0 },
    { id: 'sim-p12-id-000000000012', ref: '1912', nrp: '85010012', nama: 'EKO SAPUTRO UJI P12', satker: 'BA POLSEK NGRAMBE', thp: 5800000, lain: 0 },
    { id: 'sim-p13-id-000000000013', ref: '1913', nrp: '86010013', nama: 'RUDI HARTONO UJI P13', satker: 'GENENG', thp: 6000000, lain: 0 },
    { id: 'sim-p14-id-000000000014', ref: '1914', nrp: '86010014', nama: 'WAHYU HIDAYAT UJI P14', satker: 'GENENG', thp: 6000000, lain: 0 },
    { id: 'sim-p15-id-000000000015', ref: '1915', nrp: '86010015', nama: 'SLAMET RIYADI UJI P15', satker: 'GENENG', thp: 6000000, lain: 0 },
    { id: 'sim-p16-id-000000000016', ref: '1916', nrp: '86010016', nama: 'JOKO SUSENO UJI P16', satker: 'PITU', thp: 6000000, lain: 0 },
    { id: 'sim-p17-id-000000000017', ref: '1917', nrp: '86010017', nama: 'TEGUH WIBOWO UJI P17', satker: 'GENENG', thp: 6000000, lain: 0 },
    { id: 'sim-p18-id-000000000018', ref: '1918', nrp: '86010018', nama: 'ARIS MUNANDAR UJI P18', satker: 'GENENG', thp: 6000000, lain: 0 },
    { id: 'sim-p19-id-000000000019', ref: '1919', nrp: '86010019', nama: 'FERRY IRAWAN UJI P19', satker: 'PITU', thp: 6000000, lain: 0 },
  ];
  for (const p of simPersonas) {
    sqlLines.push(`
      INSERT INTO anggota (id, nomor_referensi, nrp, nama, satker, tanggal_lahir, status, membership_status, tgl_awal_anggota, master_thp, take_home_pay, angsuran_lain_lain, created_at, updated_at)
      SELECT '${p.id}', '${p.ref}', '${p.nrp}', '${p.nama.replace(/'/g, "''")}', '${p.satker}', '1986-05-15', 'aktif', 'ACTIVE', '2025-01-01', ${p.thp}, ${p.thp}, ${p.lain}, '${nowIso}', '${nowIso}'
      WHERE NOT EXISTS (SELECT 1 FROM anggota WHERE id = '${p.id}' OR nrp = '${p.nrp}');
    `);
  }

  // Ensure 4 simulation deposit types (POKOK, WAJIB, BELANJA, LEBARAN @ Rp 100.000)
  const simDepositTypes = [
    { id: 'dt-sim-pokok', code: 'POKOK', name: 'Simpanan Pokok', freq: 'one_time', amt: 100000, withdraw: 0, mode: 'TIDAK_DITARIK' },
    { id: 'dt-sim-wajib', code: 'WAJIB', name: 'Simpanan Wajib', freq: 'monthly', amt: 100000, withdraw: 0, mode: 'TIDAK_DITARIK' },
    { id: 'dt-sim-belanja', code: 'BELANJA', name: 'Simpanan Belanja Bulanan', freq: 'monthly', amt: 100000, withdraw: 1, mode: 'KHUSUS_BELANJA_POS' },
    { id: 'dt-sim-lebaran', code: 'LEBARAN', name: 'Simpanan Hari Raya (Lebaran)', freq: 'monthly', amt: 100000, withdraw: 1, mode: 'PENCAIRAN_MASSAL' },
  ];
  for (const dt of simDepositTypes) {
    sqlLines.push(`
      UPDATE deposit_types
      SET name = '${dt.name}',
          frequency_type = '${dt.freq}',
          default_amount = ${dt.amt},
          can_be_withdrawn = ${dt.withdraw},
          usage_mode = '${dt.mode}',
          is_active = 1,
          updated_at = '${nowIso}'
      WHERE UPPER(code) = '${dt.code}';
      INSERT INTO deposit_types (id, code, name, frequency_type, default_amount, can_be_withdrawn, is_active, usage_mode, created_at, updated_at)
      SELECT '${dt.id}', '${dt.code}', '${dt.name}', '${dt.freq}', ${dt.amt}, ${dt.withdraw}, 1, '${dt.mode}', '${nowIso}', '${nowIso}'
      WHERE NOT EXISTS (SELECT 1 FROM deposit_types WHERE UPPER(code) = '${dt.code}');
    `);
  }

  // Ensure 2 0%-interest loan types (REGULER & PEMBIAYAAN_BARANG)
  sqlLines.push(`
    UPDATE loan_types
    SET name = 'Pinjaman Reguler',
        financing_scheme = 'CASH_ZERO_INTEREST',
        default_markup_percent = 0,
        max_duration_months = 24,
        is_active = 1,
        updated_at = '${nowIso}'
    WHERE UPPER(code) = 'REGULER';
    INSERT INTO loan_types (id, code, name, max_duration_months, financing_scheme, default_markup_percent, is_active, created_at, updated_at)
    SELECT 'lt-sim-reguler', 'REGULER', 'Pinjaman Reguler', 24, 'CASH_ZERO_INTEREST', 0, 1, '${nowIso}', '${nowIso}'
    WHERE NOT EXISTS (SELECT 1 FROM loan_types WHERE UPPER(code) = 'REGULER');

    UPDATE loan_types
    SET name = 'Pembiayaan Barang (Markup Margin)',
        financing_scheme = 'GOODS_MARKUP',
        default_markup_percent = 0,
        max_duration_months = 24,
        is_active = 1,
        updated_at = '${nowIso}'
    WHERE UPPER(code) = 'PEMBIAYAAN_BARANG';
    INSERT INTO loan_types (id, code, name, max_duration_months, financing_scheme, default_markup_percent, is_active, created_at, updated_at)
    SELECT 'lt-sim-barang', 'PEMBIAYAAN_BARANG', 'Pembiayaan Barang (Markup Margin)', 24, 'GOODS_MARKUP', 0, 1, '${nowIso}', '${nowIso}'
    WHERE NOT EXISTS (SELECT 1 FROM loan_types WHERE UPPER(code) = 'PEMBIAYAAN_BARANG');
  `);

  // Set deterministic local E2E admin password on local test copy (restored by sim:restore-d1)
  const adminEmail = (process.env.E2E_ADMIN_EMAIL || 'admin@simkop.pages.dev').trim().toLowerCase();
  const adminPass = process.env.E2E_ADMIN_PASSWORD || 'Simulasi2026!';
  const passHash = hashPbkdf2Sha256(adminPass);
  sqlLines.push(`
    UPDATE users
    SET password_hash = '${passHash}',
        is_active = 1,
        can_access_pos = 1,
        updated_at = '${nowIso}'
    WHERE LOWER(email) = '${adminEmail}';
  `);

  // Bump sync_versions so client caches refresh
  if (existingTables.has('sync_versions')) {
    sqlLines.push(`UPDATE sync_versions SET version = version + 1, updated_at = '${nowIso}';`);
  }

  sqlLines.push('PRAGMA foreign_keys = ON;');

  execLocalD1Json(sqlLines.join('\n'));

  // Record hygiene baseline AFTER reset-tx completes so verify-hygiene strictly
  // measures new rows written by the app during the 12-month simulation.
  const baselineCounts = readHygieneCounts(existingTables);
  fs.mkdirSync(path.dirname(HYGIENE_FILE), { recursive: true });
  fs.writeFileSync(
    HYGIENE_FILE,
    JSON.stringify({ recordedAt: new Date().toISOString(), counts: baselineCounts }, null, 2),
    'utf8'
  );
  console.log('[OK] Local D1 transaction tables reset, artifacts cleaned, P01-P19, SKU-UJI-A/B & suppliers configured.');
  console.log(`[OK] Baseline hygiene counts saved to ${HYGIENE_FILE}:`, baselineCounts);
}

function cmdVerifyHygiene() {
  if (!fs.existsSync(HYGIENE_FILE)) {
    console.error(`[ERROR] Hygiene baseline not found: ${HYGIENE_FILE}`);
    process.exit(1);
  }
  const baseline = JSON.parse(fs.readFileSync(HYGIENE_FILE, 'utf8'));
  const existingTables = getExistingTables();
  const current = readHygieneCounts(existingTables);

  let failed = false;
  const report = {};
  for (const tbl of LEGACY_AND_AUDIT_TABLES) {
    const before = Number(baseline.counts?.[tbl] ?? 0);
    const after = Number(current[tbl] ?? 0);
    const delta = after - before;
    report[tbl] = { before, after, delta };
    if (delta !== 0) {
      failed = true;
    }
  }
  console.log(JSON.stringify({ ok: !failed, report }, null, 2));
  if (failed) {
    console.error('[FAIL] Non-zero delta detected in audit_logs or legacy tables!');
    process.exit(1);
  }
  console.log('[OK] D1 Hygiene verified: 0 delta in audit_logs and all 6 legacy tables.');
}

const subcmd = process.argv[2];
const force = process.argv.includes('--force');

switch (subcmd) {
  case 'backup':
    cmdBackup(force);
    break;
  case 'reset-tx':
    cmdResetTx();
    break;
  case 'restore':
    cmdRestore();
    break;
  case 'verify-hygiene':
    cmdVerifyHygiene();
    break;
  default:
    console.error('Usage: node e2e/scripts/d1-sim-env.mjs <backup|reset-tx|restore|verify-hygiene> [--force]');
    process.exit(1);
}
