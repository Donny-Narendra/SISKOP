#!/usr/bin/env node
/**
 * Expanded 12-Month 2026 Simulation Scenario, Golden Ledger & 5 Excel Fixture Generator
 * Outputs:
 *   1. e2e/fixtures/simulasi-2026.json
 *   2. e2e/fixtures/golden-ledger-2026.json
 *   3. e2e/reports/Kertas-Kerja-Pembanding-2026.xlsx
 *   4. e2e/fixtures/excel/*.xlsx (5 upload fixtures for Suite 1 & Suite 2)
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';
import ExcelJS from 'exceljs';

const ROOT_DIR = process.cwd();
const FIXTURES_DIR = path.join(ROOT_DIR, 'e2e', 'fixtures');
const EXCEL_DIR = path.join(FIXTURES_DIR, 'excel');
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

const PERSONA_ROLES = [
  'Kontrol normal (setor Jan-Des, cair Lebaran Mar)',
  'Cancel pembayaran simpanan Mei (-300rb, kosong 1 bln), cair Lebaran Mar',
  'Pinjaman Reguler Feb 2.4jt (12x200rb), cancel angsuran Jul lalu bayar 2 termin FIFO Ags',
  'Reject Reguler Feb 5jt; cair Reguler #1 Mar 1.2jt; Top-Up #2 Jun 2jt + paralel Barang 1jt (5x200rb)',
  'Cair Lebaran Mar (300rb); mulai Jun Tarif Lebaran Personal -> 300rb/bln',
  'Cancel pencairan Lebaran Mar (saldo utuh 1.2jt); uji negatif blokir tarik Simpanan Belanja Ags',
  'Freeze Apr-Jun (bebas iuran, 0 setor); Unfreeze Jul (lanjut rutin 300rb/bln tanpa rapel)',
  'Dana Talangan #1 Mei 600rb; bayar & cancel Jun 200rb; lunas Jul 200rb + Ags 400rb; #2 Nov 300rb',
  'Pinjaman Bayar Sendiri Apr 1.5jt; bayar Mei 500rb; tambah Jun 1jt; lunas Sep 1jt + Okt 1jt',
  'POS Tunai 4x (Feb,Mei,Ags,Nov @400rb) + POS Simpanan Belanja 4x (Mar,Jun,Sep,Des @200rb)',
  'POS Bon Toko Apr 400rb; Overdue Override Jun 80rb; lunas Jul 480rb; Bon Des 400rb (SHU Tertahan 100rb)',
  'Setor Jan-Ags; POS Tunai Mei 520rb; POS Belanja Ags 200rb; Kliring Resign Surplus Sep 2jt (PENDING_RAT)',
  'Split POS 3 Metode Mei (210rb: Tunai 60rb + Belanja 100rb + Bon 50rb); BayarBonModal parsial+cancel+lunas Jun',
  'Reguler #1 Jan 1jt (10x100rb); Bulk Audit Mode 1 (Catat Kas) Mei 300rb; tunggal Jun 100rb; Top-Up #2 Jun 1.2jt',
  'Setoran Gabungan /admin/setoran Jul 550rb (Simp 300rb + Reg 200rb + Bon 50rb) + Cancel Bon; Impor Potong Gaji Ags',
  'Matriks Pinjaman (PITU): Barang Mar 600rb (6x100rb); Batch FIFO + Cancel; Impor Potong Gaji Ags',
  'Satker GENENG: Simpanan rutin + peserta Impor Potong Gaji Ags + target Impor Gagal Debet 250rb',
  'Kliring Defisit: Setor Jan-Jun (1.6jt), Reguler Apr 2.4jt, Jul Defisit -> RESIGNED_DEBT 400rb; cicil Ags 150rb; lunas Sep 250rb -> RESIGNED',
  'Reguler Jan 600rb (6x100rb); Bulk Audit Mode 2 (Histori Tanpa Kas) Apr 200rb; angsur rutin Mei-Ags',
];

const EXPECTED_IDS = [
  { code: 'P01', nrp: '78020830' },
  { code: 'P02', nrp: '78030091' },
  { code: 'P03', nrp: '78050597' },
  { code: 'P04', nrp: '79071340' },
  { code: 'P05', nrp: '83110131' },
  { code: 'P06', nrp: '84030456' },
  { code: 'P07', nrp: '84041176' },
  { code: 'P08', nrp: '85010008' },
  { code: 'P09', nrp: '85010009' },
  { code: 'P10', nrp: '85010010' },
  { code: 'P11', nrp: '85010011' },
  { code: 'P12', nrp: '85010012' },
  { code: 'P13', nrp: '86010013' },
  { code: 'P14', nrp: '86010014' },
  { code: 'P15', nrp: '86010015' },
  { code: 'P16', nrp: '86010016' },
  { code: 'P17', nrp: '86010017' },
  { code: 'P18', nrp: '86010018' },
  { code: 'P19', nrp: '86010019' },
];

function select19Personas() {
  const res = queryLocalD1(`
    SELECT id, nomor_referensi, nrp, nama, satker, master_thp, take_home_pay, angsuran_lain_lain, tanggal_lahir
    FROM anggota
    WHERE (UPPER(COALESCE(membership_status, '')) = 'ACTIVE' OR LOWER(COALESCE(status, '')) = 'aktif')
    ORDER BY nrp ASC
    LIMIT 100;
  `);
  const rows = res[0]?.results ?? [];
  const byNrp = new Map(rows.map((r) => [String(r.nrp), r]));

  const picked = [];
  for (const exp of EXPECTED_IDS) {
    const found = byNrp.get(exp.nrp);
    if (found) picked.push(found);
  }
  if (picked.length < 19) {
    for (const r of rows) {
      if (picked.length >= 19) break;
      if (!picked.some((p) => p.id === r.id)) picked.push(r);
    }
  }
  if (picked.length < 19) {
    throw new Error(`Hanya ditemukan ${picked.length} anggota aktif (butuh 19). Jalankan "node e2e/scripts/d1-sim-env.mjs reset-tx" terlebih dahulu.`);
  }

  return picked.slice(0, 19).map((row, idx) => ({
    code: `P${String(idx + 1).padStart(2, '0')}`,
    id: String(row.id),
    nomor_referensi: row.nomor_referensi ? String(row.nomor_referensi) : null,
    nrp: String(row.nrp),
    nama: String(row.nama),
    satker: String(row.satker || ''),
    master_thp: Number(row.master_thp ?? row.take_home_pay ?? 0),
    angsuran_lain_lain: Number(row.angsuran_lain_lain ?? 0),
    roleSummary: PERSONA_ROLES[idx],
  }));
}

function buildScenario(personas) {
  const allCodes = personas.map((p) => p.code); // P01-P19
  const activeAprJun = allCodes.filter((c) => c !== 'P07');
  const activeJulAug = allCodes.filter((c) => c !== 'P18');
  const activeSepDec = allCodes.filter((c) => c !== 'P12' && c !== 'P18');

  // Exclude P15, P16, P17 from manual SAVINGS_BATCH in Aug because they are paid via Salary Import!
  const manualAugCodes = activeJulAug.filter((c) => !['P15', 'P16', 'P17'].includes(c));

  return {
    fiscalYear: 2026,
    generatedAt: new Date().toISOString(),
    options: {
      freezeRule: 'OPTION_B_BEBAS_IURAN',
      suite1Personas: 19,
      coversForms: Array.from({ length: 32 }, (_, i) => `F${String(i + 1).padStart(2, '0')}`),
    },
    suppliers: [
      { id: 'sup-sim-s1', name: 'Supplier Uji S1 (Tunai)', paymentMode: 'tunai' },
      { id: 'sup-sim-s2', name: 'Supplier Uji S2 (Kredit)', paymentMode: 'kredit' },
    ],
    products: {
      SKU_UJI_A: { sku: 'SKU-UJI-A', name: 'Beras Premium Uji 5Kg', buy_price: 60000, sell_price: 80000, createdVia: 'seed' },
      SKU_UJI_B: { sku: 'SKU-UJI-B', name: 'Minyak Goreng Uji 2L', buy_price: 30000, sell_price: 40000, createdVia: 'seed' },
      SKU_UJI_C: { sku: 'SKU-UJI-C', name: 'Gula Pasir Uji 4Kg', buy_price: 50000, sell_price: 70000, category: 'SEMBAKO-UJI', createdVia: 'ui' },
    },
    personas,
    months: [
      {
        month: 1,
        period: '2026-01',
        events: [
          { type: 'CATEGORY_CREATE', date: '2026-01-02', name: 'SEMBAKO-UJI', description: 'Kategori uji otomatis Suite 1' },
          { type: 'PRODUCT_CREATE', date: '2026-01-02', sku: 'SKU-UJI-C', name: 'Gula Pasir Uji 4Kg', category: 'SEMBAKO-UJI', unit: 'pak', buyPrice: 50000, sellPrice: 70000 },
          {
            type: 'SAVINGS_BATCH',
            date: '2026-01-10',
            periodYear: 2026,
            periodMonth: 1,
            includePokok: true,
            personas: allCodes,
            note: 'Setoran perdana Jan 2026 (Pokok+Wajib+Belanja+Lebaran @100rb) x 19 persona',
          },
          {
            type: 'STOCK_PURCHASE',
            date: '2026-01-12',
            invoiceNumber: 'INV-SUP-001',
            supplierName: 'Supplier Uji S1 (Tunai)',
            paymentMethod: 'tunai',
            items: [
              { sku: 'SKU-UJI-A', qty: 50, unitCost: 60000 },
              { sku: 'SKU-UJI-B', qty: 40, unitCost: 30000 },
            ],
            totalAmount: 4200000,
          },
          {
            type: 'LOAN_APPLY_APPROVE',
            date: '2026-01-15',
            persona: 'P14',
            loanTypeCode: 'REGULER',
            amount: 1000000,
            tenor: 10,
            purpose: 'Pinjaman Reguler #1 P14 (Uji Bulk Audit Mode 1)',
            refKey: 'P14_REG_1',
          },
          {
            type: 'LOAN_APPLY_APPROVE',
            date: '2026-01-15',
            persona: 'P19',
            loanTypeCode: 'REGULER',
            amount: 600000,
            tenor: 6,
            purpose: 'Pinjaman Reguler P19 (Uji Bulk Audit Mode 2)',
            refKey: 'P19_REG_1',
          },
        ],
      },
      {
        month: 2,
        period: '2026-02',
        events: [
          { type: 'SAVINGS_BATCH', date: '2026-02-10', periodYear: 2026, periodMonth: 2, includePokok: false, personas: allCodes },
          {
            type: 'STOCK_PURCHASE',
            date: '2026-02-05',
            invoiceNumber: 'INV-SUP-002',
            supplierName: 'Supplier Uji S2 (Kredit)',
            paymentMethod: 'kredit',
            dueDate: '2026-03-31',
            items: [{ sku: 'SKU-UJI-C', qty: 10, unitCost: 50000 }],
            totalAmount: 500000,
          },
          {
            type: 'PURCHASE_RETURN',
            date: '2026-02-08',
            invoiceNumber: 'INV-SUP-002',
            supplierName: 'Supplier Uji S2 (Kredit)',
            items: [{ sku: 'SKU-UJI-C', qty: 2, unitCost: 50000 }],
            totalAmount: 100000,
            reducePayable: true,
            reason: 'Kemasan rusak 2 pak SKU-UJI-C',
          },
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
          {
            type: 'SUPPLIER_PAYABLE_SETTLE',
            date: '2026-03-04',
            invoiceNumber: 'INV-SUP-002',
            supplierName: 'Supplier Uji S2 (Kredit)',
            amount: 400000,
          },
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
            type: 'LOAN_APPLY_APPROVE',
            date: '2026-03-14',
            persona: 'P16',
            loanTypeCode: 'PEMBIAYAAN_BARANG',
            amount: 600000,
            costPrice: 600000,
            markupAmount: 0,
            itemDescription: 'Pembiayaan Barang Uji P16 (PITU)',
            tenor: 6,
            purpose: 'Uji Filter Satker PITU + Batch FIFO + Cancel',
            refKey: 'P16_BRG_1',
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
          {
            type: 'STOCK_OPNAME',
            date: '2026-04-04',
            sku: 'SKU-UJI-C',
            systemQty: 8,
            physicalQty: 7,
            unitCost: 50000,
            varianceQty: -1,
            varianceAmount: -50000,
            note: 'Selisih opname 1 pak SKU-UJI-C susut gudang',
          },
          { type: 'SAVINGS_BATCH', date: '2026-04-10', periodYear: 2026, periodMonth: 4, includePokok: false, personas: activeAprJun },
          { type: 'LOAN_REPAY', date: '2026-04-12', persona: 'P03', refKey: 'P03_REG_1', terms: 1, expectedAmount: 200000 },
          { type: 'LOAN_REPAY', date: '2026-04-12', persona: 'P04', refKey: 'P04_REG_1', terms: 1, expectedAmount: 200000 },
          {
            type: 'LOAN_MATRIX_BATCH_CANCEL_REPAY',
            date: '2026-04-12',
            persona: 'P16',
            satker: 'PITU',
            refKey: 'P16_BRG_1',
            terms: 1,
            expectedAmount: 100000,
            note: 'F24 Matriks Pinjaman: Filter Satker PITU -> Batch FIFO -> Cancel -> Bayar Ulang',
          },
          {
            type: 'LOAN_BULK_AUDIT_NO_CASH',
            date: '2026-04-13',
            persona: 'P19',
            refKey: 'P19_REG_1',
            terms: 2,
            expectedAmount: 200000,
            mode: 'MODE_2_HISTORI_TANPA_KAS',
            note: 'F25 Bulk Audit Mode 2: 2 termin Feb-Mar (0 baris cash_flow baru)',
          },
          {
            type: 'LOAN_APPLY_APPROVE',
            date: '2026-04-14',
            persona: 'P18',
            loanTypeCode: 'REGULER',
            amount: 2400000,
            tenor: 12,
            purpose: 'Pinjaman Reguler P18 (Skenario Kliring Defisit)',
            refKey: 'P18_REG_1',
          },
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
          { type: 'LOAN_REPAY', date: '2026-05-12', persona: 'P16', refKey: 'P16_BRG_1', terms: 1, expectedAmount: 100000 },
          { type: 'LOAN_REPAY', date: '2026-05-12', persona: 'P18', refKey: 'P18_REG_1', terms: 1, expectedAmount: 200000 },
          { type: 'LOAN_REPAY', date: '2026-05-12', persona: 'P19', refKey: 'P19_REG_1', terms: 1, expectedAmount: 100000 },
          {
            type: 'LOAN_BULK_AUDIT_CASH',
            date: '2026-05-13',
            persona: 'P14',
            refKey: 'P14_REG_1',
            terms: 3,
            expectedAmount: 300000,
            mode: 'MODE_1_CATAT_KAS',
            note: 'F25 Bulk Audit Mode 1: 3 termin Feb-Apr (Catat Kas +300rb)',
          },
          {
            type: 'DANA_TALANGAN_RECORD',
            date: '2026-05-15',
            persona: 'P08',
            amount: 600000,
            dueDate: '2026-08-31',
            notes: 'Dana Talangan #1 P08',
          },
          {
            type: 'DANA_TALANGAN_EXCEL_IMPORT',
            date: '2026-05-15',
            file: 'e2e/fixtures/excel/impor-gagal-debet-2026.xlsx',
            rows: [
              { persona: 'P17', amount: 250000, dueDate: '2026-08-31' },
              { persona: 'P13', amount: 250000, dueDate: '2026-08-31' },
            ],
            totalAmount: 500000,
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
          {
            type: 'POS_SHIFT_PARK_AND_SPLIT',
            date: '2026-05-22',
            openingCash: 100000,
            parkedSale: {
              customerType: 'UMUM',
              items: [{ sku: 'SKU-UJI-C', qty: 2, sellPrice: 70000 }],
              totalAmount: 140000,
              cashReceived: 150000,
              change: 10000,
            },
            splitSale: {
              persona: 'P13',
              items: [{ sku: 'SKU-UJI-C', qty: 3, sellPrice: 70000 }],
              totalAmount: 210000,
              cashPart: 60000,
              savingsPart: 100000,
              bonTokoPart: 50000,
              dueDate: '2026-07-15',
            },
            expectedShiftCashTotal: 200000,
            expectedShiftNonCashTotal: 150000,
            expectedShiftOmzet: 350000,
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
          { type: 'LOAN_REPAY', date: '2026-06-12', persona: 'P16', refKey: 'P16_BRG_1', terms: 1, expectedAmount: 100000 },
          { type: 'LOAN_REPAY', date: '2026-06-12', persona: 'P18', refKey: 'P18_REG_1', terms: 1, expectedAmount: 200000 },
          { type: 'LOAN_REPAY', date: '2026-06-12', persona: 'P19', refKey: 'P19_REG_1', terms: 1, expectedAmount: 100000 },
          { type: 'LOAN_DETAIL_SINGLE_PAY', date: '2026-06-12', persona: 'P14', refKey: 'P14_REG_1', terms: 1, expectedAmount: 100000 },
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
            type: 'LOAN_TOPUP_APPROVE',
            date: '2026-06-14',
            persona: 'P14',
            loanTypeCode: 'REGULER',
            amount: 1200000,
            tenor: 12,
            settlementAmount: 600000,
            purpose: 'Top-Up Reguler #2 P14 (kompensasi sisa 600rb)',
            refKey: 'P14_REG_2',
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
          {
            type: 'BON_TOKO_PARTIAL_CANCEL_SETTLE',
            date: '2026-06-22',
            persona: 'P13',
            firstAmount: 20000,
            secondAmount: 30000,
            totalAmount: 50000,
            note: 'F27 BayarBonModal: parsial 20rb -> cancel -> bayar ulang 20rb -> lunasi 30rb (PAID)',
          },
        ],
      },
      {
        month: 7,
        period: '2026-07',
        events: [
          { type: 'MEMBER_UNFREEZE_PAY_ARREARS', date: '2026-07-05', persona: 'P07', arrearsMonths: [], expectedArrearsTotal: 0 },
          {
            type: 'MEMBER_RESIGN_DEFICIT_CLEARANCE',
            date: '2026-07-06',
            persona: 'P18',
            savingsOffset: 1600000,
            loanBalance: 2000000,
            expectedDeficit: 400000,
            resultingStatus: 'RESIGNED_DEBT',
          },
          {
            type: 'LOAN_APPLY_APPROVE',
            date: '2026-07-08',
            persona: 'P15',
            loanTypeCode: 'REGULER',
            amount: 1000000,
            tenor: 5,
            purpose: 'Pinjaman Reguler P15 (Uji Setoran Gabungan)',
            refKey: 'P15_REG_1',
          },
          {
            type: 'POS_BON_TOKO',
            date: '2026-07-09',
            persona: 'P15',
            items: [{ sku: 'SKU-UJI-C', qty: 1, sellPrice: 70000 }],
            totalAmount: 70000,
            dueDate: '2026-09-15',
            overdueOverride: false,
          },
          {
            type: 'SETORAN_GABUNGAN_CANCEL_BON',
            date: '2026-07-10',
            persona: 'P15',
            periodYear: 2026,
            periodMonth: 7,
            savingsAmount: 300000,
            loanRefKey: 'P15_REG_1',
            loanAmount: 200000,
            bonAmount: 50000,
            totalAmount: 550000,
          },
          {
            type: 'SAVINGS_BATCH',
            date: '2026-07-10',
            periodYear: 2026,
            periodMonth: 7,
            includePokok: false,
            personas: activeJulAug.filter((c) => c !== 'P15'),
          },
          { type: 'LOAN_REPAY', date: '2026-07-12', persona: 'P03', refKey: 'P03_REG_1', terms: 1, expectedAmount: 200000 },
          { type: 'LOAN_REPAY_CANCEL', date: '2026-07-13', persona: 'P03', refKey: 'P03_REG_1', expectedAmount: 200000 },
          { type: 'LOAN_REPAY', date: '2026-07-14', persona: 'P04', refKey: 'P04_REG_2', terms: 1, expectedAmount: 200000 },
          { type: 'LOAN_REPAY', date: '2026-07-14', persona: 'P04', refKey: 'P04_BRG_1', terms: 1, expectedAmount: 200000 },
          { type: 'LOAN_REPAY', date: '2026-07-14', persona: 'P14', refKey: 'P14_REG_2', terms: 1, expectedAmount: 100000 },
          { type: 'LOAN_REPAY', date: '2026-07-14', persona: 'P16', refKey: 'P16_BRG_1', terms: 1, expectedAmount: 100000 },
          { type: 'LOAN_REPAY', date: '2026-07-14', persona: 'P19', refKey: 'P19_REG_1', terms: 1, expectedAmount: 100000 },
          { type: 'DANA_TALANGAN_PAY', date: '2026-07-16', persona: 'P08', amount: 200000, method: 'tunai' },
          { type: 'BON_TOKO_PAY', date: '2026-07-18', persona: 'P11', amount: 480000, method: 'tunai' },
        ],
      },
      {
        month: 8,
        period: '2026-08',
        events: [
          { type: 'SAVINGS_BATCH', date: '2026-08-10', periodYear: 2026, periodMonth: 8, includePokok: false, personas: manualAugCodes },
          {
            type: 'SALARY_IMPORT_BATCH',
            date: '2026-08-10',
            satker: 'GENENG',
            file: 'e2e/fixtures/excel/impor-potong-gaji-geneng-2026-08.xlsx',
            entries: [
              { persona: 'P15', wajib: 100000, belanja: 100000, lebaran: 100000, loanRefKey: 'P15_REG_1', loan: 200000, bon: 20000, failedDebit: 0 },
              { persona: 'P16', wajib: 100000, belanja: 100000, lebaran: 100000, loanRefKey: 'P16_BRG_1', loan: 100000, bon: 0, failedDebit: 0 },
              { persona: 'P17', wajib: 100000, belanja: 100000, lebaran: 100000, loanRefKey: null, loan: 0, bon: 0, failedDebit: 250000 },
            ],
            note: 'F29 Impor Potong Gaji Satker GENENG (Simpanan + Pinjaman + Bon Toko + Gagal Debet)',
          },
          { type: 'SISA_KLIRING_PAY', date: '2026-08-11', persona: 'P18', amount: 150000, method: 'tunai', expectedStatusAfter: 'RESIGNED_DEBT' },
          { type: 'LOAN_REPAY', date: '2026-08-12', persona: 'P03', refKey: 'P03_REG_1', terms: 2, expectedAmount: 400000 },
          { type: 'LOAN_REPAY', date: '2026-08-12', persona: 'P04', refKey: 'P04_REG_2', terms: 1, expectedAmount: 200000 },
          { type: 'LOAN_REPAY', date: '2026-08-12', persona: 'P04', refKey: 'P04_BRG_1', terms: 1, expectedAmount: 200000 },
          { type: 'LOAN_REPAY', date: '2026-08-12', persona: 'P14', refKey: 'P14_REG_2', terms: 1, expectedAmount: 100000 },
          { type: 'LOAN_REPAY', date: '2026-08-12', persona: 'P19', refKey: 'P19_REG_1', terms: 1, expectedAmount: 100000 },
          { type: 'DANA_TALANGAN_PAY', date: '2026-08-15', persona: 'P08', amount: 400000, method: 'tunai' },
          { type: 'DANA_TALANGAN_PAY', date: '2026-08-15', persona: 'P13', amount: 250000, method: 'tunai' },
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
          { type: 'SISA_KLIRING_PAY', date: '2026-09-08', persona: 'P18', amount: 250000, method: 'tunai', expectedStatusAfter: 'RESIGNED' },
          { type: 'SAVINGS_BATCH', date: '2026-09-10', periodYear: 2026, periodMonth: 9, includePokok: false, personas: activeSepDec },
          { type: 'LOAN_REPAY', date: '2026-09-12', persona: 'P03', refKey: 'P03_REG_1', terms: 1, expectedAmount: 200000 },
          { type: 'LOAN_REPAY', date: '2026-09-12', persona: 'P04', refKey: 'P04_REG_2', terms: 1, expectedAmount: 200000 },
          { type: 'LOAN_REPAY', date: '2026-09-12', persona: 'P04', refKey: 'P04_BRG_1', terms: 1, expectedAmount: 200000 },
          { type: 'LOAN_REPAY', date: '2026-09-12', persona: 'P14', refKey: 'P14_REG_2', terms: 1, expectedAmount: 100000 },
          { type: 'LOAN_REPAY', date: '2026-09-12', persona: 'P15', refKey: 'P15_REG_1', terms: 1, expectedAmount: 200000 },
          { type: 'LOAN_REPAY', date: '2026-09-12', persona: 'P16', refKey: 'P16_BRG_1', terms: 1, expectedAmount: 100000 },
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
          { type: 'LOAN_REPAY', date: '2026-10-12', persona: 'P14', refKey: 'P14_REG_2', terms: 1, expectedAmount: 100000 },
          { type: 'LOAN_REPAY', date: '2026-10-12', persona: 'P15', refKey: 'P15_REG_1', terms: 1, expectedAmount: 200000 },
          { type: 'LOAN_REPAY', date: '2026-10-12', persona: 'P16', refKey: 'P16_BRG_1', terms: 1, expectedAmount: 100000 },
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
          { type: 'LOAN_REPAY', date: '2026-11-12', persona: 'P14', refKey: 'P14_REG_2', terms: 1, expectedAmount: 100000 },
          { type: 'LOAN_REPAY', date: '2026-11-12', persona: 'P15', refKey: 'P15_REG_1', terms: 1, expectedAmount: 200000 },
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
          { type: 'LOAN_REPAY', date: '2026-12-12', persona: 'P14', refKey: 'P14_REG_2', terms: 1, expectedAmount: 100000 },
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

function buildGoldenLedger(scenario) {
  const { personas, products } = scenario;
  const costBySku = {
    'SKU-UJI-A': products.SKU_UJI_A.buy_price,
    'SKU-UJI-B': products.SKU_UJI_B.buy_price,
    'SKU-UJI-C': products.SKU_UJI_C.buy_price,
  };

  let cash = 0;
  let inventory = 0;
  let loans = 0;
  let danaTalangan = 0;
  let bayarSendiri = 0;
  let bonToko = 0;
  let sisaKliring = 0;
  let supplierPayable = 0;
  let savings = 0;
  let ytdOmzet = 0;
  let ytdHpp = 0;
  let ytdOpnameAdj = 0;
  let ytdHistoricalEquityAdj = 0; // Bulk Audit Mode 2 (loan reduced without cash inflow)
  const stock = { 'SKU-UJI-A': 0, 'SKU-UJI-B': 0, 'SKU-UJI-C': 0 };

  const savingsByPersona = Object.fromEntries(personas.map((p) => [p.code, 0]));
  const usahaByPersona = Object.fromEntries(personas.map((p) => [p.code, 0]));
  const bonByPersona = Object.fromEntries(personas.map((p) => [p.code, 0]));
  const statusByPersona = Object.fromEntries(personas.map((p) => [p.code, 'ACTIVE']));
  const frozenShuSavings = {};
  const lebaranRateByPersona = Object.fromEntries(personas.map((p) => [p.code, 100000]));

  const monthly = [];
  for (const m of scenario.months) {
    let cashIn = 0;
    let cashOut = 0;

    const addCashIn = (v) => { cash += v; cashIn += v; };
    const addCashOut = (v) => { cash -= v; cashOut += v; };
    const sellItems = (items) => {
      let cogs = 0;
      let rev = 0;
      for (const it of items) {
        stock[it.sku] -= it.qty;
        cogs += it.qty * costBySku[it.sku];
        rev += it.qty * it.sellPrice;
      }
      inventory -= cogs;
      ytdOmzet += rev;
      ytdHpp += cogs;
      return rev;
    };

    for (const ev of m.events) {
      switch (ev.type) {
        case 'CATEGORY_CREATE':
        case 'PRODUCT_CREATE':
        case 'LOAN_APPLY_REJECT':
        case 'MEMBER_FREEZE':
        case 'MEMBER_UNFREEZE_PAY_ARREARS':
        case 'NEGATIVE_BELANJA_WITHDRAW':
          break;
        case 'PERSONAL_LEBARAN_RATE':
          lebaranRateByPersona[ev.persona] = ev.amount;
          break;
        case 'SAVINGS_BATCH':
          for (const code of ev.personas) {
            const amt = (ev.includePokok ? 100000 : 0) + 100000 + 100000 + lebaranRateByPersona[code];
            addCashIn(amt);
            savings += amt;
            savingsByPersona[code] += amt;
          }
          break;
        case 'SAVINGS_CANCEL':
          addCashOut(ev.expectedAmount);
          savings -= ev.expectedAmount;
          savingsByPersona[ev.persona] -= ev.expectedAmount;
          break;
        case 'STOCK_PURCHASE':
          for (const it of ev.items) stock[it.sku] += it.qty;
          inventory += ev.totalAmount;
          if (ev.paymentMethod === 'kredit') {
            supplierPayable += ev.totalAmount;
          } else {
            addCashOut(ev.totalAmount);
          }
          break;
        case 'PURCHASE_RETURN':
          for (const it of ev.items) stock[it.sku] -= it.qty;
          inventory -= ev.totalAmount;
          if (ev.reducePayable) supplierPayable -= ev.totalAmount;
          else addCashIn(ev.totalAmount);
          break;
        case 'SUPPLIER_PAYABLE_SETTLE':
          addCashOut(ev.amount);
          supplierPayable -= ev.amount;
          break;
        case 'STOCK_OPNAME':
          stock[ev.sku] = ev.physicalQty;
          inventory += ev.varianceAmount; // negative shrinkage
          ytdOpnameAdj += ev.varianceAmount;
          break;
        case 'LOAN_APPLY_APPROVE':
          addCashOut(ev.amount);
          loans += ev.amount;
          break;
        case 'LOAN_TOPUP_APPROVE':
          addCashOut(ev.amount - ev.settlementAmount);
          loans += ev.amount - ev.settlementAmount;
          break;
        case 'LOAN_REPAY':
        case 'LOAN_MATRIX_BATCH_CANCEL_REPAY':
        case 'LOAN_DETAIL_SINGLE_PAY':
        case 'LOAN_BULK_AUDIT_CASH':
          addCashIn(ev.expectedAmount);
          loans -= ev.expectedAmount;
          break;
        case 'LOAN_REPAY_CANCEL':
          // Paired with LOAN_REPAY right before it — net effect is zero after cancel
          addCashOut(ev.expectedAmount);
          loans += ev.expectedAmount;
          break;
        case 'LOAN_BULK_AUDIT_NO_CASH':
          // Mode 2: Loan principal reduced without cash_flow -> balanced via historical equity adjustment
          loans -= ev.expectedAmount;
          ytdHistoricalEquityAdj -= ev.expectedAmount;
          break;
        case 'LEBARAN_DISBURSE':
          for (const code of ev.personas) {
            if (code === ev.cancelPersonaAfter) continue; // Cancelled immediately -> net 0
            addCashOut(ev.expectedPerMember);
            savings -= ev.expectedPerMember;
            savingsByPersona[code] -= ev.expectedPerMember;
          }
          break;
        case 'DANA_TALANGAN_RECORD':
          addCashOut(ev.amount);
          danaTalangan += ev.amount;
          break;
        case 'DANA_TALANGAN_EXCEL_IMPORT':
          addCashOut(ev.totalAmount);
          danaTalangan += ev.totalAmount;
          break;
        case 'DANA_TALANGAN_PAY':
          addCashIn(ev.amount);
          danaTalangan -= ev.amount;
          break;
        case 'DANA_TALANGAN_CANCEL_PAY':
          addCashOut(ev.expectedAmount);
          danaTalangan += ev.expectedAmount;
          break;
        case 'BAYAR_SENDIRI_ADD':
          addCashOut(ev.amount);
          bayarSendiri += ev.amount;
          break;
        case 'BAYAR_SENDIRI_PAY':
          addCashIn(ev.amount);
          bayarSendiri -= ev.amount;
          break;
        case 'POS_CASH': {
          const rev = sellItems(ev.items);
          addCashIn(rev);
          usahaByPersona[ev.persona] += rev;
          break;
        }
        case 'POS_BELANJA': {
          const rev = sellItems(ev.items);
          savings -= rev;
          savingsByPersona[ev.persona] -= rev;
          usahaByPersona[ev.persona] += rev;
          break;
        }
        case 'POS_BON_TOKO': {
          const rev = sellItems(ev.items);
          bonToko += rev;
          bonByPersona[ev.persona] += rev;
          usahaByPersona[ev.persona] += rev;
          break;
        }
        case 'POS_SHIFT_PARK_AND_SPLIT': {
          sellItems(ev.parkedSale.items);
          addCashIn(ev.parkedSale.totalAmount);
          const sp = ev.splitSale;
          sellItems(sp.items);
          addCashIn(sp.cashPart);
          savings -= sp.savingsPart;
          savingsByPersona[sp.persona] -= sp.savingsPart;
          bonToko += sp.bonTokoPart;
          bonByPersona[sp.persona] += sp.bonTokoPart;
          usahaByPersona[sp.persona] += sp.totalAmount;
          break;
        }
        case 'BON_TOKO_PAY':
          addCashIn(ev.amount);
          bonToko -= ev.amount;
          bonByPersona[ev.persona] -= ev.amount;
          break;
        case 'BON_TOKO_PARTIAL_CANCEL_SETTLE':
          addCashIn(ev.totalAmount);
          bonToko -= ev.totalAmount;
          bonByPersona[ev.persona] -= ev.totalAmount;
          break;
        case 'SETORAN_GABUNGAN_CANCEL_BON':
          addCashIn(ev.totalAmount);
          savings += ev.savingsAmount;
          savingsByPersona[ev.persona] += ev.savingsAmount;
          loans -= ev.loanAmount;
          bonToko -= ev.bonAmount;
          bonByPersona[ev.persona] -= ev.bonAmount;
          break;
        case 'SALARY_IMPORT_BATCH':
          for (const en of ev.entries) {
            const sv = en.wajib + en.belanja + en.lebaran;
            const tot = sv + en.loan + en.bon + en.failedDebit;
            addCashIn(tot);
            savings += sv;
            savingsByPersona[en.persona] += sv;
            loans -= en.loan;
            bonToko -= en.bon;
            bonByPersona[en.persona] -= en.bon;
            danaTalangan -= en.failedDebit;
          }
          break;
        case 'MEMBER_RESIGN_CLEARANCE':
          frozenShuSavings[ev.persona] = savingsByPersona[ev.persona];
          addCashOut(ev.expectedSurplus);
          savings -= ev.expectedSurplus;
          savingsByPersona[ev.persona] -= ev.expectedSurplus;
          statusByPersona[ev.persona] = 'PENDING_RAT';
          break;
        case 'MEMBER_RESIGN_DEFICIT_CLEARANCE':
          frozenShuSavings[ev.persona] = ev.savingsOffset;
          savings -= ev.savingsOffset;
          savingsByPersona[ev.persona] -= ev.savingsOffset;
          loans -= ev.loanBalance;
          sisaKliring += ev.expectedDeficit;
          statusByPersona[ev.persona] = 'RESIGNED_DEBT';
          break;
        case 'SISA_KLIRING_PAY':
          addCashIn(ev.amount);
          sisaKliring -= ev.amount;
          if (ev.expectedStatusAfter === 'RESIGNED') {
            statusByPersona[ev.persona] = 'PENDING_RAT';
          }
          break;
        default:
          throw new Error(`Unknown event type: ${ev.type}`);
      }
    }

    const totalReceivables = loans + danaTalangan + bayarSendiri + bonToko + sisaKliring;
    const totalAktiva = cash + inventory + totalReceivables;
    const ytdShuAccrual = (ytdOmzet - ytdHpp) + ytdOpnameAdj;
    const totalPassiva = savings + supplierPayable + ytdShuAccrual + ytdHistoricalEquityAdj;
    const variance = totalAktiva - totalPassiva;

    if (variance !== 0) {
      throw new Error(`Golden Ledger variance != 0 at ${m.period}: Aktiva=${totalAktiva}, Passiva=${totalPassiva}, Variance=${variance}`);
    }

    monthly.push({
      month: m.month,
      period: m.period,
      cashIn,
      cashOut,
      endingCash: cash,
      endingInventory: inventory,
      endingLoans: loans,
      endingDanaTalangan: danaTalangan,
      endingBayarSendiri: bayarSendiri,
      endingBonToko: bonToko,
      endingSisaKliring: sisaKliring,
      endingSupplierPayable: supplierPayable,
      endingSavings: savings,
      ytdOmzet,
      ytdHpp,
      ytdOpnameAdj,
      ytdHistoricalEquityAdj,
      ytdShuAccrual,
      totalReceivables,
      totalAktiva,
      totalPassiva,
      variance,
      endingStock: { ...stock },
    });
  }

  const last = monthly[monthly.length - 1];
  const ratSettings = {
    reserve_fund_pct: 20,
    member_borrower_pct: 30,
    member_depositor_pct: 25,
    management_fund_pct: 10,
    employee_fund_pct: 5,
    social_fund_pct: 5,
    education_fund_pct: 5,
  };

  const totalShuSavingsBasis = personas.reduce(
    (s, p) => s + (frozenShuSavings[p.code] ?? savingsByPersona[p.code]),
    0
  );
  const totalShuUsahaBasis = personas.reduce((s, p) => s + usahaByPersona[p.code], 0);

  function computeShuBreakdown(shuBase) {
    const jasaModalPool = Math.round((shuBase * ratSettings.member_depositor_pct) / 100);
    const jasaUsahaPool = Math.round((shuBase * ratSettings.member_borrower_pct) / 100);
    return personas.map((p) => {
      const svBasis = frozenShuSavings[p.code] ?? savingsByPersona[p.code];
      const usBasis = usahaByPersona[p.code];
      const jasaModal = totalShuSavingsBasis > 0 ? Math.round((svBasis / totalShuSavingsBasis) * jasaModalPool) : 0;
      const jasaUsaha = totalShuUsahaBasis > 0 ? Math.round((usBasis / totalShuUsahaBasis) * jasaUsahaPool) : 0;
      const totalShu = jasaModal + jasaUsaha;
      const activeBon = bonByPersona[p.code] || 0;
      const bonTokoOffset = activeBon > 0 ? Math.min(totalShu, activeBon) : 0;
      return {
        code: p.code,
        id: p.id,
        nrp: p.nrp,
        nama: p.nama,
        status: statusByPersona[p.code],
        savingsEnding: savingsByPersona[p.code],
        shuSavingsBasis: svBasis,
        shuUsahaBasis: usBasis,
        jasaModal,
        jasaUsaha,
        totalShu,
        activeBonToko: activeBon,
        bonTokoOffset,
        netCashShu: Math.max(0, totalShu - bonTokoOffset),
      };
    });
  }

  return {
    fiscalYear: 2026,
    monthly,
    yearEnd: {
      endingCash: last.endingCash,
      endingInventory: last.endingInventory,
      endingLoans: last.endingLoans,
      endingDanaTalangan: last.endingDanaTalangan,
      endingBayarSendiri: last.endingBayarSendiri,
      endingBonToko: last.endingBonToko,
      endingSisaKliring: last.endingSisaKliring,
      endingSupplierPayable: last.endingSupplierPayable,
      totalAktiva: last.totalAktiva,
      endingSavings: last.endingSavings,
      shuAccrual: last.ytdShuAccrual,
      ytdHistoricalEquityAdj: last.ytdHistoricalEquityAdj,
      totalPassiva: last.totalPassiva,
      variance: last.variance,
      retail: {
        omzet: last.ytdOmzet,
        hpp: last.ytdHpp,
        opnameAdj: last.ytdOpnameAdj,
        shuAccrual: last.ytdShuAccrual,
        shuDeferredBonToko: 100000, // P11 Bon Des 400rb (HPP 300rb, margin 100rb)
        shuRealizedCash: last.ytdShuAccrual - 100000,
        remainingStockA: last.endingStock['SKU-UJI-A'],
        remainingStockB: last.endingStock['SKU-UJI-B'],
        remainingStockC: last.endingStock['SKU-UJI-C'],
      },
      ratSettings,
      shuDistributionAccrual: computeShuBreakdown(last.ytdShuAccrual),
      shuDistributionRealizedCash: computeShuBreakdown(last.ytdShuAccrual - 100000),
    },
  };
}

async function exportExcelWorkbook(golden) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'SISKOP 32-Form Audit Simulation';
  wb.created = new Date();

  const ws1 = wb.addWorksheet('Arus_Kas_12_Bulan');
  ws1.columns = [
    { header: 'Periode', key: 'period', width: 12 },
    { header: 'Kas Masuk', key: 'cashIn', width: 16 },
    { header: 'Kas Keluar', key: 'cashOut', width: 16 },
    { header: 'Saldo Kas Akhir', key: 'endingCash', width: 18 },
    { header: 'Persediaan', key: 'endingInventory', width: 16 },
    { header: 'Piutang Pinjaman', key: 'endingLoans', width: 16 },
    { header: 'Dana Talangan', key: 'endingDanaTalangan', width: 14 },
    { header: 'Bayar Sendiri', key: 'endingBayarSendiri', width: 14 },
    { header: 'Bon Toko', key: 'endingBonToko', width: 14 },
    { header: 'Sisa Kliring', key: 'endingSisaKliring', width: 14 },
    { header: 'Total Aktiva', key: 'totalAktiva', width: 18 },
    { header: 'Hutang Supplier', key: 'endingSupplierPayable', width: 16 },
    { header: 'Total Simpanan', key: 'endingSavings', width: 18 },
    { header: 'SHU Akrual YTD', key: 'ytdShuAccrual', width: 16 },
    { header: 'Penyesuaian Mode 2', key: 'ytdHistoricalEquityAdj', width: 18 },
    { header: 'Total Passiva', key: 'totalPassiva', width: 18 },
    { header: 'Selisih Neraca', key: 'variance', width: 14 },
  ];
  ws1.getRow(1).font = { bold: true };
  for (const m of golden.monthly) ws1.addRow(m);
  for (let c = 2; c <= 17; c += 1) ws1.getColumn(c).numFmt = '#,##0';

  const ws2 = wb.addWorksheet('Neraca_dan_Retail');
  ws2.columns = [
    { header: 'Kategori', key: 'category', width: 22 },
    { header: 'Pos Akuntansi / KPI', key: 'item', width: 42 },
    { header: 'Target Golden Ledger (Rp)', key: 'amount', width: 24 },
  ];
  ws2.getRow(1).font = { bold: true };
  const ye = golden.yearEnd;
  const rows2 = [
    { category: 'AKTIVA', item: 'Saldo Kas Bersih Brankas (31 Des 2026)', amount: ye.endingCash },
    { category: 'AKTIVA', item: `Persediaan Gudang (${ye.retail.remainingStockA}xA + ${ye.retail.remainingStockB}xB + ${ye.retail.remainingStockC}xC)`, amount: ye.endingInventory },
    { category: 'AKTIVA', item: 'Piutang Pinjaman Mesin 1', amount: ye.endingLoans },
    { category: 'AKTIVA', item: 'Piutang Dana Talangan', amount: ye.endingDanaTalangan },
    { category: 'AKTIVA', item: 'Piutang Bayar Sendiri', amount: ye.endingBayarSendiri },
    { category: 'AKTIVA', item: 'Piutang Bon Toko', amount: ye.endingBonToko },
    { category: 'AKTIVA', item: 'Piutang SISA_KLIRING (P18)', amount: ye.endingSisaKliring },
    { category: 'AKTIVA', item: 'TOTAL AKTIVA', amount: ye.totalAktiva },
    { category: 'PASSIVA', item: 'Hutang Dagang Supplier (S2)', amount: ye.endingSupplierPayable },
    { category: 'PASSIVA', item: 'Total Simpanan Anggota Aktif', amount: ye.endingSavings },
    { category: 'PASSIVA', item: 'SHU Tahun Berjalan (Akrual)', amount: ye.shuAccrual },
    { category: 'PASSIVA', item: 'Penyesuaian Histori Bulk Audit Mode 2', amount: ye.ytdHistoricalEquityAdj },
    { category: 'PASSIVA', item: 'TOTAL PASSIVA', amount: ye.totalPassiva },
    { category: 'REKONSILIASI', item: 'Selisih Neraca (Aktiva - Passiva)', amount: ye.variance },
    { category: 'RETAIL', item: 'Omzet Penjualan Retail 2026', amount: ye.retail.omzet },
    { category: 'RETAIL', item: 'HPP Retail 2026', amount: ye.retail.hpp },
    { category: 'RETAIL', item: 'Penyesuaian Stock Opname SKU-UJI-C (-1 unit)', amount: ye.retail.opnameAdj },
    { category: 'RETAIL', item: 'SHU Akrual (Laba Kotor + Opname)', amount: ye.retail.shuAccrual },
    { category: 'RETAIL', item: 'SHU Tertahan Bon Toko (P11 Des)', amount: ye.retail.shuDeferredBonToko },
    { category: 'RETAIL', item: 'SHU Terealisasi Kas', amount: ye.retail.shuRealizedCash },
  ];
  for (const r of rows2) ws2.addRow(r);
  ws2.getColumn(3).numFmt = '#,##0';

  const ws3 = wb.addWorksheet('Rincian_SHU_19_Persona');
  ws3.columns = [
    { header: 'Persona', key: 'code', width: 10 },
    { header: 'NRP', key: 'nrp', width: 14 },
    { header: 'Nama', key: 'nama', width: 30 },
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
  for (let c = 5; c <= 10; c += 1) ws3.getColumn(c).numFmt = '#,##0';

  fs.mkdirSync(REPORTS_DIR, { recursive: true });
  const outXlsx = path.join(REPORTS_DIR, 'Kertas-Kerja-Pembanding-2026.xlsx');
  await wb.xlsx.writeFile(outXlsx);
  return outXlsx;
}

async function generateTestExcelFixtures(personas) {
  fs.mkdirSync(EXCEL_DIR, { recursive: true });
  const byCode = Object.fromEntries(personas.map((p) => [p.code, p]));
  const files = [];

  // 1. impor-anggota-uji.xlsx (8 columns including satker)
  {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Data Anggota');
    ws.columns = [
      { header: 'nomor_referensi', key: 'nomor_referensi', width: 18 },
      { header: 'nrp', key: 'nrp', width: 16 },
      { header: 'nama', key: 'nama', width: 28 },
      { header: 'satker', key: 'satker', width: 16 },
      { header: 'tanggal_lahir', key: 'tanggal_lahir', width: 16 },
      { header: 'bank_account_number', key: 'bank_account_number', width: 20 },
      { header: 'membership_status', key: 'membership_status', width: 18 },
      { header: 'tgl_awal_anggota', key: 'tgl_awal_anggota', width: 18 },
    ];
    ws.addRow({ nomor_referensi: '9921', nrp: '99010021', nama: 'ANGGOTA IMPOR UJI SATU', satker: 'GENENG', tanggal_lahir: '1990-02-10', bank_account_number: '12345678901', membership_status: 'ACTIVE', tgl_awal_anggota: '2026-01-01' });
    ws.addRow({ nomor_referensi: '9922', nrp: '99010022', nama: 'ANGGOTA IMPOR UJI DUA', satker: 'PITU', tanggal_lahir: '1991-06-20', bank_account_number: '12345678902', membership_status: 'ACTIVE', tgl_awal_anggota: '2026-01-01' });
    const out = path.join(EXCEL_DIR, 'impor-anggota-uji.xlsx');
    await wb.xlsx.writeFile(out);
    files.push(out);
  }

  // 2. impor-potong-gaji-geneng-2026-08.xlsx (row 4 exact headers matching salaryImportService.ts)
  {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Tagihan Potong Gaji');
    ws.addRow(['REKAP TAGIHAN POTONG GAJI KOPERASI']);
    ws.addRow(['Periode: Agustus 2026 | Satker: GENENG']);
    ws.addRow([]);
    ws.addRow([
      'No',
      'No. Ref',
      'NRP',
      'Nama Anggota',
      'Satker',
      'Simp. Wajib',
      'Simp. Belanja',
      'Simp. Lebaran',
      'Angsuran Pinjaman',
      'Tagihan Bon Toko',
      'Tunggakan Gagal Debet',
      'Total Tagihan Potong Gaji',
      'Realisasi Terpotong',
    ]);
    const p15 = byCode.P15;
    const p16 = byCode.P16;
    const p17 = byCode.P17;
    ws.addRow([1, p15.nomor_referensi, p15.nrp, p15.nama, 'GENENG', 100000, 100000, 100000, 200000, 20000, 0, 520000, 520000]);
    ws.addRow([2, p16.nomor_referensi, p16.nrp, p16.nama, 'GENENG', 100000, 100000, 100000, 100000, 0, 0, 400000, 400000]);
    ws.addRow([3, p17.nomor_referensi, p17.nrp, p17.nama, 'GENENG', 100000, 100000, 100000, 0, 0, 250000, 550000, 550000]);
    const out = path.join(EXCEL_DIR, 'impor-potong-gaji-geneng-2026-08.xlsx');
    await wb.xlsx.writeFile(out);
    files.push(out);
  }

  // 3. impor-gagal-debet-2026.xlsx (matching failedDebitExcelHelper.ts)
  {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Gagal Debet');
    ws.addRow(['nrp', 'nama', 'pangkat', 'total_talangan', 'sudah_dibayar', 'sisa_hutang', 'status', 'catatan']);
    const p17 = byCode.P17;
    const p13 = byCode.P13;
    ws.addRow([p17.nrp, p17.nama, '-', 250000, 0, 250000, 'AKTIF', 'Impor uji gagal debet P17 due:2026-08-31']);
    ws.addRow([p13.nrp, p13.nama, '-', 250000, 0, 250000, 'AKTIF', 'Impor uji gagal debet P13 due:2026-08-31']);
    const out = path.join(EXCEL_DIR, 'impor-gagal-debet-2026.xlsx');
    await wb.xlsx.writeFile(out);
    files.push(out);
  }

  // 4. impor-riwayat-penjualan-historis.xlsx (matching retailImporter.ts)
  {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Riwayat Penjualan');
    ws.columns = [
      { header: 'sku', key: 'sku', width: 18 },
      { header: 'name', key: 'name', width: 30 },
      { header: 'no. nota', key: 'notaNo', width: 22 },
      { header: 'sale date', key: 'saleDate', width: 14 },
      { header: 'Sale Quantity', key: 'quantity', width: 15 },
      { header: 'sale price', key: 'salePrice', width: 15 },
      { header: 'buy price', key: 'buyPrice', width: 15 },
    ];
    ws.addRow({ sku: 'SKU-UJI-A', name: 'Beras Premium Uji 5Kg', notaNo: 'HIST-UJI-2025-001', saleDate: '2025-12-10', quantity: 2, salePrice: 80000, buyPrice: 60000 });
    ws.addRow({ sku: 'SKU-UJI-B', name: 'Minyak Goreng Uji 2L', notaNo: 'HIST-UJI-2025-002', saleDate: '2025-12-15', quantity: 3, salePrice: 40000, buyPrice: 30000 });
    const out = path.join(EXCEL_DIR, 'impor-riwayat-penjualan-historis.xlsx');
    await wb.xlsx.writeFile(out);
    files.push(out);
  }

  // 5. roundtrip-jenis-simpanan.xlsx (matching depositTypesExcelHelper.ts)
  {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Jenis Simpanan');
    ws.columns = [
      { header: 'kode', key: 'kode', width: 18 },
      { header: 'nama', key: 'nama', width: 30 },
      { header: 'frekuensi', key: 'frekuensi', width: 16 },
      { header: 'default_jumlah', key: 'default_jumlah', width: 18 },
      { header: 'bisa_ditarik', key: 'bisa_ditarik', width: 16 },
      { header: 'status', key: 'status', width: 14 },
    ];
    ws.addRow({ kode: 'SUKARELA_UJI', nama: 'Simpanan Sukarela Uji Roundtrip', frekuensi: 'voluntary', default_jumlah: 75000, bisa_ditarik: 'YA', status: 'AKTIF' });
    const out = path.join(EXCEL_DIR, 'roundtrip-jenis-simpanan.xlsx');
    await wb.xlsx.writeFile(out);
    files.push(out);
  }

  return files;
}

async function main() {
  fs.mkdirSync(FIXTURES_DIR, { recursive: true });
  fs.mkdirSync(REPORTS_DIR, { recursive: true });

  const personas = select19Personas();
  const scenario = buildScenario(personas);
  const golden = buildGoldenLedger(scenario);

  const scenarioPath = path.join(FIXTURES_DIR, 'simulasi-2026.json');
  const goldenPath = path.join(FIXTURES_DIR, 'golden-ledger-2026.json');
  fs.writeFileSync(scenarioPath, JSON.stringify(scenario, null, 2), 'utf8');
  fs.writeFileSync(goldenPath, JSON.stringify(golden, null, 2), 'utf8');
  const xlsxPath = await exportExcelWorkbook(golden);
  const excelFixtures = await generateTestExcelFixtures(personas);

  console.log(`[OK] Generated ${scenarioPath} (${personas.length} personas, 12 months)`);
  console.log(`[OK] Generated ${goldenPath} (Dec Cash=${golden.yearEnd.endingCash}, Aktiva=${golden.yearEnd.totalAktiva}, Passiva=${golden.yearEnd.totalPassiva}, Variance=${golden.yearEnd.variance})`);
  console.log(`[OK] Generated ${xlsxPath}`);
  console.log(`[OK] Generated ${excelFixtures.length} Excel fixtures in ${EXCEL_DIR}:`);
  excelFixtures.forEach((f) => console.log(`     - ${path.basename(f)}`));
}

main().catch((err) => {
  console.error('[ERROR]', err);
  process.exit(1);
});
