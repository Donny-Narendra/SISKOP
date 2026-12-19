#!/usr/bin/env node
/**
 * 12-Month 2026 Simulation Scenario & Golden Ledger Generator
 * Outputs:
 *   1. e2e/fixtures/simulasi-2026.json
 *   2. e2e/fixtures/golden-ledger-2026.json
 *   3. e2e/reports/Kertas-Kerja-Pembanding-2026.xlsx
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';
import ExcelJS from 'exceljs';

const ROOT_DIR = process.cwd();
const FIXTURES_DIR = path.join(ROOT_DIR, 'e2e', 'fixtures');
const REPORTS_DIR = path.join(ROOT_DIR, 'e2e', 'reports');

if (process.argv.some((arg) => arg.includes('--remote'))) {
  console.error('[BLOCKED] --remote is strictly forbidden.');
  process.exit(1);
}

function queryLocalD1(sql) {
  const tmpFile = path.join(os.tmpdir(), `siskop-gen-${Date.now()}-${Math.random().toString(16).slice(2)}.sql`);
  fs.writeFileSync(tmpFile, sql, 'utf8');
  try {
    const stdout = execSync(
      `npx wrangler d1 execute siskop-db --local --json --file "${tmpFile}"`,
      { cwd: ROOT_DIR, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
    );
    const jsonStart = stdout.indexOf('[');
    if (jsonStart === -1) throw new Error(`Unexpected wrangler output:\n${stdout}`);
    return JSON.parse(stdout.slice(jsonStart));
  } finally {
    if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
  }
}

function select12Personas() {
  const satkers = ['BA SAT LANTAS', 'BA SAT RESKRIM', 'BA POLSEK NGRAMBE'];
  const sql = satkers
    .map(
      (s) => `
      SELECT id, nomor_referensi, nrp, nama, satker, master_thp, take_home_pay, angsuran_lain_lain, tanggal_lahir
      FROM anggota
      WHERE (UPPER(COALESCE(membership_status, '')) = 'ACTIVE' OR LOWER(COALESCE(status, '')) = 'aktif')
        AND satker = '${s.replace(/'/g, "''")}'
        AND (COALESCE(master_thp, take_home_pay, 0) - COALESCE(angsuran_lain_lain, 0)) >= 4500000
        AND (tanggal_lahir IS NULL OR tanggal_lahir >= '1978-01-01')
      ORDER BY nrp ASC
      LIMIT 4;`
    )
    .join('\n');

  const results = queryLocalD1(sql);
  const picked = [];
  for (const res of results) {
    for (const row of res.results ?? []) {
      picked.push(row);
    }
  }

  if (picked.length < 12) {
    const fallbackSql = `
      SELECT id, nomor_referensi, nrp, nama, satker, master_thp, take_home_pay, angsuran_lain_lain, tanggal_lahir
      FROM anggota
      WHERE (UPPER(COALESCE(membership_status, '')) = 'ACTIVE' OR LOWER(COALESCE(status, '')) = 'aktif')
        AND (COALESCE(master_thp, take_home_pay, 0) - COALESCE(angsuran_lain_lain, 0)) >= 4500000
      ORDER BY satker ASC, nrp ASC
      LIMIT 12;`;
    const fb = queryLocalD1(fallbackSql)[0]?.results ?? [];
    for (const row of fb) {
      if (picked.length >= 12) break;
      if (!picked.some((p) => p.id === row.id)) picked.push(row);
    }
  }

  if (picked.length < 12) {
    throw new Error(`Hanya ditemukan ${picked.length} anggota aktif memenuhi syarat THP >= 4.5jt (butuh 12).`);
  }

  const roles = [
    'Kontrol normal (setor Jan-Des, cair Lebaran Mar)',
    'Cancel pembayaran simpanan Mei (-300rb, kosong 1 bln), cair Lebaran Mar',
    'Pinjaman Reguler Feb 2.4jt (12x200rb), cancel angsuran Jul lalu bayar 2 termin FIFO Ags',
    'Reject Reguler Feb 5jt; cair Reguler #1 Mar 1.2jt; Top-Up #2 Jun 2jt + paralel Barang 1jt (5x200rb)',
    'Cair Lebaran Mar (300rb); mulai Jun Tarif Lebaran Personal -> 300rb/bln',
    'Cancel pencairan Lebaran Mar (saldo utuh 1.2jt); uji negatif blokir tarik Simpanan Belanja Ags',
    'Freeze Apr-Jun (0 setor); Unfreeze Jul + lunasi kekurangan 3 bln (900rb) + Jul (300rb)',
    'Dana Talangan #1 Mei 600rb; bayar & cancel Jun 200rb; lunas Jul 200rb + Ags 400rb; #2 Nov 300rb',
    'Pinjaman Bayar Sendiri Apr 1.5jt; bayar Mei 500rb; tambah Jun 1jt; lunas Sep 1jt + Okt 1jt',
    'POS Tunai 4x (Feb,Mei,Ags,Nov @400rb) + POS Simpanan Belanja 4x (Mar,Jun,Sep,Des @200rb)',
    'POS Bon Toko Apr 400rb; Overdue Override Jun 80rb; lunas Jul 480rb; Bon Des 400rb (SHU Tertahan 100rb)',
    'Setor Jan-Ags; POS Tunai Mei 520rb; POS Belanja Ags 200rb; Kliring Resign Surplus Sep 2jt (PENDING_RAT)',
  ];

  return picked.slice(0, 12).map((row, idx) => ({
    code: `P${String(idx + 1).padStart(2, '0')}`,
    id: String(row.id),
    nomor_referensi: row.nomor_referensi ? String(row.nomor_referensi) : null,
    nrp: String(row.nrp),
    nama: String(row.nama),
    satker: String(row.satker || ''),
    master_thp: Number(row.master_thp ?? row.take_home_pay ?? 0),
    angsuran_lain_lain: Number(row.angsuran_lain_lain ?? 0),
    roleSummary: roles[idx],
  }));
}

function buildScenario(personas) {
  const allCodes = personas.map((p) => p.code);
  const activeAprJun = allCodes.filter((c) => c !== 'P07');
  const activeSepDec = allCodes.filter((c) => c !== 'P12');

  return {
    fiscalYear: 2026,
    generatedAt: new Date().toISOString(),
    products: {
      SKU_UJI_A: { sku: 'SKU-UJI-A', name: 'Beras Premium Uji 5Kg', buy_price: 60000, sell_price: 80000 },
      SKU_UJI_B: { sku: 'SKU-UJI-B', name: 'Minyak Goreng Uji 2L', buy_price: 30000, sell_price: 40000 },
    },
    personas,
    months: [
      {
        month: 1,
        period: '2026-01',
        events: [
          {
            type: 'SAVINGS_BATCH',
            date: '2026-01-10',
            periodYear: 2026,
            periodMonth: 1,
            includePokok: true,
            personas: allCodes,
            note: 'Setoran perdana Jan 2026 (Pokok 100rb + Wajib 100rb + Belanja 100rb + Lebaran 100rb) x 12 persona = Rp 4.800.000',
          },
          {
            type: 'STOCK_PURCHASE',
            date: '2026-01-12',
            supplierName: 'Supplier Sembako Uji',
            paymentMethod: 'tunai',
            items: [
              { sku: 'SKU-UJI-A', qty: 50, unitCost: 60000 },
              { sku: 'SKU-UJI-B', qty: 40, unitCost: 30000 },
            ],
            totalAmount: 4200000,
          },
        ],
      },
      {
        month: 2,
        period: '2026-02',
        events: [
          { type: 'SAVINGS_BATCH', date: '2026-02-10', periodYear: 2026, periodMonth: 2, includePokok: false, personas: allCodes },
          {
            type: 'LOAN_APPLY_APPROVE',
            date: '2026-02-12',
            persona: 'P03',
            loanTypeCode: 'REGULER',
            amount: 2400000,
            tenor: 12,
            purpose: 'Pinjaman Reguler P03 Simulasi',
            refKey: 'P03_REG_1',
          },
          {
            type: 'LOAN_APPLY_REJECT',
            date: '2026-02-14',
            persona: 'P04',
            loanTypeCode: 'REGULER',
            amount: 5000000,
            tenor: 12,
            purpose: 'Pengajuan Reguler P04 (Uji Tolak)',
            rejectReason: 'Plafon melebihi batas kebijakan uji',
          },
          {
            type: 'POS_CASH',
            date: '2026-02-18',
            persona: 'P10',
            items: [{ sku: 'SKU-UJI-A', qty: 5, sellPrice: 80000 }],
            totalAmount: 400000,
          },
        ],
      },
      {
        month: 3,
        period: '2026-03',
        events: [
          { type: 'SAVINGS_BATCH', date: '2026-03-10', periodYear: 2026, periodMonth: 3, includePokok: false, personas: allCodes },
          { type: 'LOAN_REPAY', date: '2026-03-12', persona: 'P03', refKey: 'P03_REG_1', terms: 1, expectedAmount: 200000 },
          {
            type: 'LOAN_APPLY_APPROVE',
            date: '2026-03-14',
            persona: 'P04',
            loanTypeCode: 'REGULER',
            amount: 1200000,
            tenor: 6,
            purpose: 'Pinjaman Reguler #1 P04',
            refKey: 'P04_REG_1',
          },
          {
            type: 'POS_BELANJA',
            date: '2026-03-16',
            persona: 'P10',
            items: [{ sku: 'SKU-UJI-B', qty: 5, sellPrice: 40000 }],
            totalAmount: 200000,
          },
          {
            type: 'LEBARAN_DISBURSE',
            date: '2026-03-20',
            personas: allCodes,
            expectedPerMember: 300000,
            cancelPersonaAfter: 'P06',
          },
        ],
      },
      {
        month: 4,
        period: '2026-04',
        events: [
          { type: 'MEMBER_FREEZE', date: '2026-04-02', persona: 'P07', reason: 'Cuti / Tugas Khusus Uji Apr-Jun' },
          { type: 'SAVINGS_BATCH', date: '2026-04-10', periodYear: 2026, periodMonth: 4, includePokok: false, personas: activeAprJun },
          { type: 'LOAN_REPAY', date: '2026-04-12', persona: 'P03', refKey: 'P03_REG_1', terms: 1, expectedAmount: 200000 },
          { type: 'LOAN_REPAY', date: '2026-04-12', persona: 'P04', refKey: 'P04_REG_1', terms: 1, expectedAmount: 200000 },
          {
            type: 'BAYAR_SENDIRI_ADD',
            date: '2026-04-15',
            persona: 'P09',
            amount: 1500000,
            dueDate: '2026-10-31',
            notes: 'Pencairan awal Bayar Sendiri P09',
          },
          {
            type: 'POS_BON_TOKO',
            date: '2026-04-18',
            persona: 'P11',
            items: [{ sku: 'SKU-UJI-A', qty: 5, sellPrice: 80000 }],
            totalAmount: 400000,
            dueDate: '2026-05-15',
            overdueOverride: false,
          },
        ],
      },
      {
        month: 5,
        period: '2026-05',
        events: [
          { type: 'SAVINGS_BATCH', date: '2026-05-10', periodYear: 2026, periodMonth: 5, includePokok: false, personas: activeAprJun },
          { type: 'SAVINGS_CANCEL', date: '2026-05-11', persona: 'P02', periodYear: 2026, periodMonth: 5, expectedAmount: 300000 },
          { type: 'LOAN_REPAY', date: '2026-05-12', persona: 'P03', refKey: 'P03_REG_1', terms: 1, expectedAmount: 200000 },
          { type: 'LOAN_REPAY', date: '2026-05-12', persona: 'P04', refKey: 'P04_REG_1', terms: 1, expectedAmount: 200000 },
          {
            type: 'DANA_TALANGAN_RECORD',
            date: '2026-05-15',
            persona: 'P08',
            amount: 600000,
            dueDate: '2026-08-31',
            notes: 'Dana Talangan #1 P08',
          },
          { type: 'BAYAR_SENDIRI_PAY', date: '2026-05-16', persona: 'P09', amount: 500000, method: 'tunai' },
          {
            type: 'POS_CASH',
            date: '2026-05-18',
            persona: 'P10',
            items: [{ sku: 'SKU-UJI-A', qty: 5, sellPrice: 80000 }],
            totalAmount: 400000,
          },
          {
            type: 'POS_CASH',
            date: '2026-05-20',
            persona: 'P12',
            items: [
              { sku: 'SKU-UJI-A', qty: 5, sellPrice: 80000 },
              { sku: 'SKU-UJI-B', qty: 3, sellPrice: 40000 },
            ],
            totalAmount: 520000,
          },
        ],
      },
      {
        month: 6,
        period: '2026-06',
        events: [
          { type: 'PERSONAL_LEBARAN_RATE', date: '2026-06-02', persona: 'P05', effectiveYear: 2026, effectiveMonth: 6, amount: 300000 },
          { type: 'SAVINGS_BATCH', date: '2026-06-10', periodYear: 2026, periodMonth: 6, includePokok: false, personas: activeAprJun },
          { type: 'LOAN_REPAY', date: '2026-06-12', persona: 'P03', refKey: 'P03_REG_1', terms: 1, expectedAmount: 200000 },
          {
            type: 'LOAN_TOPUP_APPROVE',
            date: '2026-06-14',
            persona: 'P04',
            loanTypeCode: 'REGULER',
            amount: 2000000,
            tenor: 10,
            settlementAmount: 800000,
            purpose: 'Top-Up Reguler #2 P04',
            refKey: 'P04_REG_2',
          },
          {
            type: 'LOAN_APPLY_APPROVE',
            date: '2026-06-15',
            persona: 'P04',
            loanTypeCode: 'PEMBIAYAAN_BARANG',
            amount: 1000000,
            costPrice: 1000000,
            markupAmount: 0,
            itemDescription: 'Barang Elektronik Uji P04',
            tenor: 5,
            purpose: 'Pembiayaan Barang Paralel P04',
            refKey: 'P04_BRG_1',
          },
          { type: 'DANA_TALANGAN_PAY', date: '2026-06-16', persona: 'P08', amount: 200000, method: 'tunai' },
          { type: 'DANA_TALANGAN_CANCEL_PAY', date: '2026-06-17', persona: 'P08', installmentNumber: 1, expectedAmount: 200000 },
          {
            type: 'BAYAR_SENDIRI_ADD',
            date: '2026-06-18',
            persona: 'P09',
            amount: 1000000,
            dueDate: '2026-10-31',
            notes: 'Penambahan plafon Bayar Sendiri P09',
          },
          {
            type: 'POS_BELANJA',
            date: '2026-06-19',
            persona: 'P10',
            items: [{ sku: 'SKU-UJI-B', qty: 5, sellPrice: 40000 }],
            totalAmount: 200000,
          },
          {
            type: 'POS_BON_TOKO',
            date: '2026-06-20',
            persona: 'P11',
            items: [{ sku: 'SKU-UJI-B', qty: 2, sellPrice: 40000 }],
            totalAmount: 80000,
            dueDate: '2026-07-20',
            overdueOverride: true,
            overdueReason: 'Disetujui Admin untuk uji Overdue Override Jun 2026',
          },
        ],
      },
      {
        month: 7,
        period: '2026-07',
        events: [
          {
            type: 'MEMBER_UNFREEZE_PAY_ARREARS',
            date: '2026-07-05',
            persona: 'P07',
            arrearsMonths: [4, 5, 6],
            expectedArrearsTotal: 900000,
          },
          { type: 'SAVINGS_BATCH', date: '2026-07-10', periodYear: 2026, periodMonth: 7, includePokok: false, personas: allCodes },
          { type: 'LOAN_REPAY', date: '2026-07-12', persona: 'P03', refKey: 'P03_REG_1', terms: 1, expectedAmount: 200000 },
          { type: 'LOAN_REPAY_CANCEL', date: '2026-07-13', persona: 'P03', refKey: 'P03_REG_1', expectedAmount: 200000 },
          { type: 'LOAN_REPAY', date: '2026-07-14', persona: 'P04', refKey: 'P04_REG_2', terms: 1, expectedAmount: 200000 },
          { type: 'LOAN_REPAY', date: '2026-07-14', persona: 'P04', refKey: 'P04_BRG_1', terms: 1, expectedAmount: 200000 },
          { type: 'DANA_TALANGAN_PAY', date: '2026-07-16', persona: 'P08', amount: 200000, method: 'tunai' },
          { type: 'BON_TOKO_PAY', date: '2026-07-18', persona: 'P11', amount: 480000, method: 'tunai' },
        ],
      },
      {
        month: 8,
        period: '2026-08',
        events: [
          { type: 'SAVINGS_BATCH', date: '2026-08-10', periodYear: 2026, periodMonth: 8, includePokok: false, personas: allCodes },
          { type: 'LOAN_REPAY', date: '2026-08-12', persona: 'P03', refKey: 'P03_REG_1', terms: 2, expectedAmount: 400000 },
          { type: 'LOAN_REPAY', date: '2026-08-12', persona: 'P04', refKey: 'P04_REG_2', terms: 1, expectedAmount: 200000 },
          { type: 'LOAN_REPAY', date: '2026-08-12', persona: 'P04', refKey: 'P04_BRG_1', terms: 1, expectedAmount: 200000 },
          { type: 'DANA_TALANGAN_PAY', date: '2026-08-15', persona: 'P08', amount: 400000, method: 'tunai' },
          {
            type: 'POS_CASH',
            date: '2026-08-18',
            persona: 'P10',
            items: [{ sku: 'SKU-UJI-A', qty: 5, sellPrice: 80000 }],
            totalAmount: 400000,
          },
          {
            type: 'POS_BELANJA',
            date: '2026-08-19',
            persona: 'P12',
            items: [{ sku: 'SKU-UJI-B', qty: 5, sellPrice: 40000 }],
            totalAmount: 200000,
          },
          { type: 'NEGATIVE_BELANJA_WITHDRAW', date: '2026-08-22', persona: 'P06', attemptAmount: 100000 },
        ],
      },
      {
        month: 9,
        period: '2026-09',
        events: [
          { type: 'MEMBER_RESIGN_CLEARANCE', date: '2026-09-05', persona: 'P12', expectedSurplus: 2000000 },
          { type: 'SAVINGS_BATCH', date: '2026-09-10', periodYear: 2026, periodMonth: 9, includePokok: false, personas: activeSepDec },
          { type: 'LOAN_REPAY', date: '2026-09-12', persona: 'P03', refKey: 'P03_REG_1', terms: 1, expectedAmount: 200000 },
          { type: 'LOAN_REPAY', date: '2026-09-12', persona: 'P04', refKey: 'P04_REG_2', terms: 1, expectedAmount: 200000 },
          { type: 'LOAN_REPAY', date: '2026-09-12', persona: 'P04', refKey: 'P04_BRG_1', terms: 1, expectedAmount: 200000 },
          { type: 'BAYAR_SENDIRI_PAY', date: '2026-09-15', persona: 'P09', amount: 1000000, method: 'tunai' },
          {
            type: 'POS_BELANJA',
            date: '2026-09-18',
            persona: 'P10',
            items: [{ sku: 'SKU-UJI-B', qty: 5, sellPrice: 40000 }],
            totalAmount: 200000,
          },
        ],
      },
      {
        month: 10,
        period: '2026-10',
        events: [
          { type: 'SAVINGS_BATCH', date: '2026-10-10', periodYear: 2026, periodMonth: 10, includePokok: false, personas: activeSepDec },
          { type: 'LOAN_REPAY', date: '2026-10-12', persona: 'P03', refKey: 'P03_REG_1', terms: 1, expectedAmount: 200000 },
          { type: 'LOAN_REPAY', date: '2026-10-12', persona: 'P04', refKey: 'P04_REG_2', terms: 1, expectedAmount: 200000 },
          { type: 'LOAN_REPAY', date: '2026-10-12', persona: 'P04', refKey: 'P04_BRG_1', terms: 1, expectedAmount: 200000 },
          { type: 'BAYAR_SENDIRI_PAY', date: '2026-10-15', persona: 'P09', amount: 1000000, method: 'tunai' },
        ],
      },
      {
        month: 11,
        period: '2026-11',
        events: [
          { type: 'SAVINGS_BATCH', date: '2026-11-10', periodYear: 2026, periodMonth: 11, includePokok: false, personas: activeSepDec },
          { type: 'LOAN_REPAY', date: '2026-11-12', persona: 'P03', refKey: 'P03_REG_1', terms: 1, expectedAmount: 200000 },
          { type: 'LOAN_REPAY', date: '2026-11-12', persona: 'P04', refKey: 'P04_REG_2', terms: 1, expectedAmount: 200000 },
          { type: 'LOAN_REPAY', date: '2026-11-12', persona: 'P04', refKey: 'P04_BRG_1', terms: 1, expectedAmount: 200000 },
          {
            type: 'POS_CASH',
            date: '2026-11-15',
            persona: 'P10',
            items: [{ sku: 'SKU-UJI-A', qty: 5, sellPrice: 80000 }],
            totalAmount: 400000,
          },
          {
            type: 'DANA_TALANGAN_RECORD',
            date: '2026-11-18',
            persona: 'P08',
            amount: 300000,
            dueDate: '2027-01-31',
            notes: 'Dana Talangan #2 P08 (sisa akhir tahun)',
          },
        ],
      },
      {
        month: 12,
        period: '2026-12',
        events: [
          { type: 'SAVINGS_BATCH', date: '2026-12-10', periodYear: 2026, periodMonth: 12, includePokok: false, personas: activeSepDec },
          { type: 'LOAN_REPAY', date: '2026-12-12', persona: 'P03', refKey: 'P03_REG_1', terms: 1, expectedAmount: 200000 },
          { type: 'LOAN_REPAY', date: '2026-12-12', persona: 'P04', refKey: 'P04_REG_2', terms: 1, expectedAmount: 200000 },
          {
            type: 'POS_BELANJA',
            date: '2026-12-15',
            persona: 'P10',
            items: [{ sku: 'SKU-UJI-B', qty: 5, sellPrice: 40000 }],
            totalAmount: 200000,
          },
          {
            type: 'POS_BON_TOKO',
            date: '2026-12-18',
            persona: 'P11',
            items: [{ sku: 'SKU-UJI-A', qty: 5, sellPrice: 80000 }],
            totalAmount: 400000,
            dueDate: '2027-01-18',
            overdueOverride: false,
          },
        ],
      },
    ],
  };
}

function buildGoldenLedger(personas) {
  // Verified monthly progression (all figures in IDR)
  const monthly = [
    { month: 1, period: '2026-01', cashIn: 4800000, cashOut: 4200000, endingCash: 600000, endingInventory: 4200000, endingLoans: 0, endingDanaTalangan: 0, endingBayarSendiri: 0, endingBonToko: 0, endingSavings: 4800000, ytdShuAccrual: 0 },
    { month: 2, period: '2026-02', cashIn: 4000000, cashOut: 2400000, endingCash: 2200000, endingInventory: 3900000, endingLoans: 2400000, endingDanaTalangan: 0, endingBayarSendiri: 0, endingBonToko: 0, endingSavings: 8400000, ytdShuAccrual: 100000 },
    { month: 3, period: '2026-03', cashIn: 3800000, cashOut: 4500000, endingCash: 1500000, endingInventory: 3750000, endingLoans: 3400000, endingDanaTalangan: 0, endingBayarSendiri: 0, endingBonToko: 0, endingSavings: 8500000, ytdShuAccrual: 150000 },
    { month: 4, period: '2026-04', cashIn: 3700000, cashOut: 1500000, endingCash: 3700000, endingInventory: 3450000, endingLoans: 3000000, endingDanaTalangan: 0, endingBayarSendiri: 1500000, endingBonToko: 400000, endingSavings: 11800000, ytdShuAccrual: 250000 },
    { month: 5, period: '2026-05', cashIn: 4820000, cashOut: 600000, endingCash: 7920000, endingInventory: 2760000, endingLoans: 2600000, endingDanaTalangan: 600000, endingBayarSendiri: 1000000, endingBonToko: 400000, endingSavings: 14800000, ytdShuAccrual: 480000 },
    { month: 6, period: '2026-06', cashIn: 3700000, cashOut: 3200000, endingCash: 8420000, endingInventory: 2550000, endingLoans: 4600000, endingDanaTalangan: 600000, endingBayarSendiri: 2000000, endingBonToko: 480000, endingSavings: 18100000, ytdShuAccrual: 550000 },
    { month: 7, period: '2026-07', cashIn: 5780000, cashOut: 0, endingCash: 14200000, endingInventory: 2550000, endingLoans: 4200000, endingDanaTalangan: 400000, endingBayarSendiri: 2000000, endingBonToko: 0, endingSavings: 22800000, ytdShuAccrual: 550000 },
    { month: 8, period: '2026-08', cashIn: 5400000, cashOut: 0, endingCash: 19600000, endingInventory: 2100000, endingLoans: 3400000, endingDanaTalangan: 0, endingBayarSendiri: 2000000, endingBonToko: 0, endingSavings: 26400000, ytdShuAccrual: 700000 },
    { month: 9, period: '2026-09', cashIn: 5100000, cashOut: 2000000, endingCash: 22700000, endingInventory: 1950000, endingLoans: 2800000, endingDanaTalangan: 0, endingBayarSendiri: 1000000, endingBonToko: 0, endingSavings: 27700000, ytdShuAccrual: 750000 },
    { month: 10, period: '2026-10', cashIn: 5100000, cashOut: 0, endingCash: 27800000, endingInventory: 1950000, endingLoans: 2200000, endingDanaTalangan: 0, endingBayarSendiri: 0, endingBonToko: 0, endingSavings: 31200000, ytdShuAccrual: 750000 },
    { month: 11, period: '2026-11', cashIn: 4500000, cashOut: 300000, endingCash: 32000000, endingInventory: 1650000, endingLoans: 1600000, endingDanaTalangan: 300000, endingBayarSendiri: 0, endingBonToko: 0, endingSavings: 34700000, ytdShuAccrual: 850000 },
    { month: 12, period: '2026-12', cashIn: 3900000, cashOut: 0, endingCash: 35900000, endingInventory: 1200000, endingLoans: 1200000, endingDanaTalangan: 300000, endingBayarSendiri: 0, endingBonToko: 400000, endingSavings: 38000000, ytdShuAccrual: 1000000 },
  ].map((m) => {
    const totalReceivables = m.endingLoans + m.endingDanaTalangan + m.endingBayarSendiri + m.endingBonToko;
    const totalAktiva = m.endingCash + m.endingInventory + totalReceivables;
    const totalPassiva = m.endingSavings + m.ytdShuAccrual;
    const variance = totalAktiva - totalPassiva;
    if (variance !== 0) {
      throw new Error(`Golden Ledger variance != 0 at ${m.period}: Aktiva=${totalAktiva}, Passiva=${totalPassiva}`);
    }
    return { ...m, totalReceivables, totalAktiva, totalPassiva, variance };
  });

  // Per-persona year-end balances & SHU contribution basis
  // Note: P12 resigned in Sep with frozen basis (savings=2,000,000, shopping=720,000), status=PENDING_RAT
  const personaStats = {
    P01: { savingsEnding: 3400000, shuSavingsBasis: 3400000, shuUsahaBasis: 0, activeBonToko: 0, status: 'ACTIVE' },
    P02: { savingsEnding: 3100000, shuSavingsBasis: 3100000, shuUsahaBasis: 0, activeBonToko: 0, status: 'ACTIVE' },
    P03: { savingsEnding: 3400000, shuSavingsBasis: 3400000, shuUsahaBasis: 0, activeBonToko: 0, status: 'ACTIVE' },
    P04: { savingsEnding: 3400000, shuSavingsBasis: 3400000, shuUsahaBasis: 0, activeBonToko: 0, status: 'ACTIVE' },
    P05: { savingsEnding: 4800000, shuSavingsBasis: 4800000, shuUsahaBasis: 0, activeBonToko: 0, status: 'ACTIVE' },
    P06: { savingsEnding: 3700000, shuSavingsBasis: 3700000, shuUsahaBasis: 0, activeBonToko: 0, status: 'ACTIVE' },
    P07: { savingsEnding: 3400000, shuSavingsBasis: 3400000, shuUsahaBasis: 0, activeBonToko: 0, status: 'ACTIVE' },
    P08: { savingsEnding: 3400000, shuSavingsBasis: 3400000, shuUsahaBasis: 0, activeBonToko: 0, status: 'ACTIVE' },
    P09: { savingsEnding: 3400000, shuSavingsBasis: 3400000, shuUsahaBasis: 0, activeBonToko: 0, status: 'ACTIVE' },
    P10: { savingsEnding: 2600000, shuSavingsBasis: 2600000, shuUsahaBasis: 2400000, activeBonToko: 0, status: 'ACTIVE' },
    P11: { savingsEnding: 3400000, shuSavingsBasis: 3400000, shuUsahaBasis: 880000, activeBonToko: 400000, status: 'ACTIVE' },
    P12: { savingsEnding: 0, shuSavingsBasis: 2000000, shuUsahaBasis: 720000, activeBonToko: 0, status: 'PENDING_RAT' },
  };

  const totalShuSavingsBasis = Object.values(personaStats).reduce((s, p) => s + p.shuSavingsBasis, 0);
  const totalShuUsahaBasis = Object.values(personaStats).reduce((s, p) => s + p.shuUsahaBasis, 0);

  // Align with createDefaultRatSettings in functions/api/year-end/index.ts
  const ratSettings = {
    reserve_fund_pct: 20,
    member_borrower_pct: 30, // Jasa Usaha
    member_depositor_pct: 25, // Jasa Modal
    management_fund_pct: 10,
    employee_fund_pct: 5,
    social_fund_pct: 5,
    education_fund_pct: 5,
  };

  function computeShuBreakdown(shuBase) {
    const jasaModalPool = Math.round((shuBase * ratSettings.member_depositor_pct) / 100);
    const jasaUsahaPool = Math.round((shuBase * ratSettings.member_borrower_pct) / 100);
    return personas.map((p) => {
      const st = personaStats[p.code];
      const jasaModal = totalShuSavingsBasis > 0 ? Math.round((st.shuSavingsBasis / totalShuSavingsBasis) * jasaModalPool) : 0;
      const jasaUsaha = totalShuUsahaBasis > 0 ? Math.round((st.shuUsahaBasis / totalShuUsahaBasis) * jasaUsahaPool) : 0;
      const totalShu = jasaModal + jasaUsaha;
      const bonTokoOffset = st.activeBonToko > 0 ? Math.min(totalShu, st.activeBonToko) : 0;
      return {
        code: p.code,
        id: p.id,
        nrp: p.nrp,
        nama: p.nama,
        status: st.status,
        savingsEnding: st.savingsEnding,
        shuSavingsBasis: st.shuSavingsBasis,
        shuUsahaBasis: st.shuUsahaBasis,
        jasaModal,
        jasaUsaha,
        totalShu,
        activeBonToko: st.activeBonToko,
        bonTokoOffset,
        netCashShu: Math.max(0, totalShu - bonTokoOffset),
      };
    });
  }

  return {
    fiscalYear: 2026,
    monthly,
    yearEnd: {
      endingCash: 35900000,
      endingInventory: 1200000,
      endingLoans: 1200000,
      endingDanaTalangan: 300000,
      endingBayarSendiri: 0,
      endingBonToko: 400000,
      totalAktiva: 39000000,
      endingSavings: 38000000,
      shuAccrual: 1000000,
      totalPassiva: 39000000,
      variance: 0,
      retail: {
        omzet: 4000000,
        hpp: 3000000,
        shuAccrual: 1000000,
        shuDeferredBonToko: 100000,
        shuRealizedCash: 900000,
        remainingStockA: 15,
        remainingStockB: 10,
      },
      ratSettings,
      shuDistributionAccrual: computeShuBreakdown(1000000),
      shuDistributionRealizedCash: computeShuBreakdown(900000),
    },
  };
}

async function exportExcelWorkbook(golden) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'SISKOP 12-Month Audit Simulation';
  wb.created = new Date();

  // Sheet 1: Arus_Kas_12_Bulan
  const ws1 = wb.addWorksheet('Arus_Kas_12_Bulan');
  ws1.columns = [
    { header: 'Periode', key: 'period', width: 12 },
    { header: 'Kas Masuk', key: 'cashIn', width: 16 },
    { header: 'Kas Keluar', key: 'cashOut', width: 16 },
    { header: 'Saldo Kas Akhir', key: 'endingCash', width: 18 },
    { header: 'Persediaan', key: 'endingInventory', width: 16 },
    { header: 'Total Piutang', key: 'totalReceivables', width: 16 },
    { header: 'Total Aktiva', key: 'totalAktiva', width: 18 },
    { header: 'Total Simpanan', key: 'endingSavings', width: 18 },
    { header: 'SHU Akrual YTD', key: 'ytdShuAccrual', width: 16 },
    { header: 'Total Passiva', key: 'totalPassiva', width: 18 },
    { header: 'Selisih Neraca', key: 'variance', width: 14 },
  ];
  ws1.getRow(1).font = { bold: true };
  for (const m of golden.monthly) {
    ws1.addRow(m);
  }
  for (let c = 2; c <= 11; c += 1) {
    ws1.getColumn(c).numFmt = '#,##0';
  }

  // Sheet 2: Neraca_dan_Retail
  const ws2 = wb.addWorksheet('Neraca_dan_Retail');
  ws2.columns = [
    { header: 'Kategori', key: 'category', width: 22 },
    { header: 'Pos Akuntansi / KPI', key: 'item', width: 38 },
    { header: 'Target Golden Ledger (Rp)', key: 'amount', width: 24 },
  ];
  ws2.getRow(1).font = { bold: true };
  const ye = golden.yearEnd;
  const rows2 = [
    { category: 'AKTIVA', item: 'Saldo Kas Bersih Brankas (31 Des 2026)', amount: ye.endingCash },
    { category: 'AKTIVA', item: 'Persediaan Gudang (15xA + 10xB)', amount: ye.endingInventory },
    { category: 'AKTIVA', item: 'Piutang Pinjaman Mesin 1 (P03 + P04)', amount: ye.endingLoans },
    { category: 'AKTIVA', item: 'Piutang Dana Talangan (P08)', amount: ye.endingDanaTalangan },
    { category: 'AKTIVA', item: 'Piutang Bayar Sendiri (P09)', amount: ye.endingBayarSendiri },
    { category: 'AKTIVA', item: 'Piutang Bon Toko (P11)', amount: ye.endingBonToko },
    { category: 'AKTIVA', item: 'TOTAL AKTIVA', amount: ye.totalAktiva },
    { category: 'PASSIVA', item: 'Total Simpanan 11 Anggota Aktif', amount: ye.endingSavings },
    { category: 'PASSIVA', item: 'SHU Tahun Berjalan (Akrual)', amount: ye.shuAccrual },
    { category: 'PASSIVA', item: 'TOTAL PASSIVA', amount: ye.totalPassiva },
    { category: 'REKONSILIASI', item: 'Selisih Neraca (Aktiva - Passiva)', amount: ye.variance },
    { category: 'RETAIL', item: 'Omzet Penjualan Retail 2026', amount: ye.retail.omzet },
    { category: 'RETAIL', item: 'HPP Retail 2026', amount: ye.retail.hpp },
    { category: 'RETAIL', item: 'SHU Akrual (Laba Kotor)', amount: ye.retail.shuAccrual },
    { category: 'RETAIL', item: 'SHU Tertahan Bon Toko (P11 Des)', amount: ye.retail.shuDeferredBonToko },
    { category: 'RETAIL', item: 'SHU Terealisasi Kas', amount: ye.retail.shuRealizedCash },
  ];
  for (const r of rows2) ws2.addRow(r);
  ws2.getColumn(3).numFmt = '#,##0';

  // Sheet 3: Rincian_SHU_12_Persona
  const ws3 = wb.addWorksheet('Rincian_SHU_12_Persona');
  ws3.columns = [
    { header: 'Persona', key: 'code', width: 10 },
    { header: 'NRP', key: 'nrp', width: 14 },
    { header: 'Nama', key: 'nama', width: 28 },
    { header: 'Status', key: 'status', width: 14 },
    { header: 'Basis Simpanan', key: 'shuSavingsBasis', width: 16 },
    { header: 'Basis Usaha', key: 'shuUsahaBasis', width: 16 },
    { header: 'SHU Akrual (Total)', key: 'totalShuAccrual', width: 18 },
    { header: 'SHU Realized (Total)', key: 'totalShuRealized', width: 18 },
    { header: 'Bon Toko Aktif', key: 'activeBonToko', width: 16 },
    { header: 'Net Kas SHU (Akrual)', key: 'netCashAccrual', width: 18 },
  ];
  ws3.getRow(1).font = { bold: true };
  ye.shuDistributionAccrual.forEach((acc, idx) => {
    const real = ye.shuDistributionRealizedCash[idx];
    ws3.addRow({
      code: acc.code,
      nrp: acc.nrp,
      nama: acc.nama,
      status: acc.status,
      shuSavingsBasis: acc.shuSavingsBasis,
      shuUsahaBasis: acc.shuUsahaBasis,
      totalShuAccrual: acc.totalShu,
      totalShuRealized: real.totalShu,
      activeBonToko: acc.activeBonToko,
      netCashAccrual: acc.netCashShu,
    });
  });
  for (let c = 5; c <= 10; c += 1) {
    ws3.getColumn(c).numFmt = '#,##0';
  }

  fs.mkdirSync(REPORTS_DIR, { recursive: true });
  const outXlsx = path.join(REPORTS_DIR, 'Kertas-Kerja-Pembanding-2026.xlsx');
  await wb.xlsx.writeFile(outXlsx);
  return outXlsx;
}

async function main() {
  fs.mkdirSync(FIXTURES_DIR, { recursive: true });
  fs.mkdirSync(REPORTS_DIR, { recursive: true });

  const personas = select12Personas();
  const scenario = buildScenario(personas);
  const golden = buildGoldenLedger(personas);

  const scenarioPath = path.join(FIXTURES_DIR, 'simulasi-2026.json');
  const goldenPath = path.join(FIXTURES_DIR, 'golden-ledger-2026.json');
  fs.writeFileSync(scenarioPath, JSON.stringify(scenario, null, 2), 'utf8');
  fs.writeFileSync(goldenPath, JSON.stringify(golden, null, 2), 'utf8');
  const xlsxPath = await exportExcelWorkbook(golden);

  console.log(`[OK] Generated ${scenarioPath} (${personas.length} personas, 12 months)`);
  console.log(`[OK] Generated ${goldenPath} (Dec Cash=${golden.yearEnd.endingCash}, Aktiva=${golden.yearEnd.totalAktiva}, Passiva=${golden.yearEnd.totalPassiva}, Variance=${golden.yearEnd.variance})`);
  console.log(`[OK] Generated ${xlsxPath}`);
}

main().catch((err) => {
  console.error('[ERROR]', err);
  process.exit(1);
});
