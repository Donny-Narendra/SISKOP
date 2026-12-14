import { describe, it, expect } from 'vitest';
import {
  exportMemberShuExcel,
  exportMemberShuPdf,
  SHU_SHEET_RECIPIENTS,
  SHU_SHEET_SATKER_RECAP,
} from './shuDistributionExporter';
import type { MemberShuPreviewRow } from '../services/yearEndClosingService';
import { SATKER_ALL } from './satkerHelper';

const sampleRows: MemberShuPreviewRow[] = [
  {
    memberId: 'm-1',
    nomor_referensi: '001',
    nrp: '78010011',
    nama: 'Budi Santoso',
    satker: 'PITU',
    totalSavingsContribution: 12_000_000,
    totalTransactionContribution: 4_500_000,
    jasaModalAmount: 420_000,
    jasaUsahaAmount: 315_000,
    totalShuReceived: 735_000,
  },
  {
    memberId: 'm-2',
    nomor_referensi: '002',
    nrp: '81020022',
    nama: 'Siti Aminah',
    satker: 'NGAWI',
    totalSavingsContribution: 20_000_000,
    totalTransactionContribution: 8_000_000,
    jasaModalAmount: 700_000,
    jasaUsahaAmount: 560_000,
    totalShuReceived: 1_260_000,
  },
  {
    memberId: 'm-3',
    nomor_referensi: null,
    nrp: '85030033',
    nama: 'Andi Wijaya',
    satker: 'PITU',
    totalSavingsContribution: 5_000_000,
    totalTransactionContribution: 1_500_000,
    jasaModalAmount: 175_000,
    jasaUsahaAmount: 105_000,
    totalShuReceived: 280_000,
  },
];

describe('shuDistributionExporter', () => {
  it('exports Excel workbook with 2 sheets, 11 columns including Tanda Tangan Penerima, row height 24, and =SUM formulas', async () => {
    const wb = await exportMemberShuExcel({
      rows: sampleRows,
      fiscalYear: 2026,
      satkerFilter: SATKER_ALL,
      basisLabel: 'Terealisasi Kas (Realized Cash)',
      depositorPct: 25,
      borrowerPct: 30,
      autoSave: false,
    });

    expect(wb.worksheets.map((s) => s.name)).toEqual([
      SHU_SHEET_RECIPIENTS,
      SHU_SHEET_SATKER_RECAP,
    ]);

    const ws1 = wb.getWorksheet(SHU_SHEET_RECIPIENTS)!;
    // Banner (4 rows) + blank (1) + header (row 6) + 3 data rows (7..9) + total (row 10)
    const headerRow = ws1.getRow(6);
    const headers = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((c) =>
      String(headerRow.getCell(c).value)
    );
    expect(headers).toEqual([
      'No',
      'No. Ref',
      'NRP',
      'Nama Anggota',
      'Satker',
      'Kontribusi Simpanan (Rp)',
      'Kontribusi Transaksi (Rp)',
      'Jasa Simpanan (25%) (Rp)',
      'Jasa Usaha / Peminjam (30%) (Rp)',
      'Total SHU Diterima (Rp)',
      'Tanda Tangan Penerima',
    ]);

    expect(ws1.getRow(7).height).toBe(24);
    expect(ws1.getRow(7).getCell(11).value).toBe('1. ......................');
    expect(ws1.getRow(8).getCell(11).value).toBe('2. ......................');
    expect(ws1.getRow(7).getCell(11).alignment?.horizontal).toBe('left');
    expect(ws1.getRow(8).getCell(11).alignment?.horizontal).toBe('right');

    const totalRow1 = ws1.getRow(10);
    expect(totalRow1.getCell(6).value).toEqual({
      formula: 'SUM(F7:F9)',
      result: 37_000_000,
    });
    expect(totalRow1.getCell(10).value).toEqual({
      formula: 'SUM(J7:J9)',
      result: 2_275_000,
    });

    const ws2 = wb.getWorksheet(SHU_SHEET_SATKER_RECAP)!;
    // Sorted descending by totalShu: NGAWI (1,260,000) before PITU (1,015,000)
    expect(ws2.getRow(7).getCell(2).value).toBe('NGAWI');
    expect(ws2.getRow(7).getCell(3).value).toBe(1);
    expect(ws2.getRow(7).getCell(8).value).toBe(1_260_000);

    expect(ws2.getRow(8).getCell(2).value).toBe('PITU');
    expect(ws2.getRow(8).getCell(3).value).toBe(2);
    expect(ws2.getRow(8).getCell(8).value).toBe(1_015_000);

    const totalRow2 = ws2.getRow(9);
    expect(totalRow2.getCell(3).value).toEqual({
      formula: 'SUM(C7:C8)',
      result: 3,
    });
    expect(totalRow2.getCell(8).value).toEqual({
      formula: 'SUM(H7:H8)',
      result: 2_275_000,
    });
  });

  it('handles empty rows gracefully in Excel without broken SUM formulas', async () => {
    const wb = await exportMemberShuExcel({
      rows: [],
      fiscalYear: 2026,
      satkerFilter: 'PITU',
      basisLabel: 'Akrual (Laba Buku Penuh)',
      autoSave: false,
    });

    const ws1 = wb.getWorksheet(SHU_SHEET_RECIPIENTS)!;
    const totalRow1 = ws1.getRow(7);
    expect(totalRow1.getCell(4).value).toBe('TOTAL (0 Anggota)');
    expect(totalRow1.getCell(10).value).toBe(0);

    const ws2 = wb.getWorksheet(SHU_SHEET_SATKER_RECAP)!;
    const totalRow2 = ws2.getRow(7);
    expect(totalRow2.getCell(2).value).toBe('TOTAL KESELURUHAN');
    expect(totalRow2.getCell(8).value).toBe(0);
  });

  it('generates Landscape A4 PDF for all satker, specific satker, and empty rows', () => {
    const docAll = exportMemberShuPdf({
      rows: sampleRows,
      fiscalYear: 2026,
      satkerFilter: SATKER_ALL,
      basisLabel: 'Terealisasi Kas (Realized Cash)',
      depositorPct: 25,
      borrowerPct: 30,
      autoSave: false,
    });
    expect(docAll.internal.pageSize.getWidth()).toBeGreaterThan(
      docAll.internal.pageSize.getHeight()
    );
    expect(docAll.getNumberOfPages()).toBeGreaterThanOrEqual(1);

    const docPitu = exportMemberShuPdf({
      rows: sampleRows.filter((r) => r.satker === 'PITU'),
      fiscalYear: 2026,
      satkerFilter: 'PITU',
      basisLabel: 'Terealisasi Kas (Realized Cash)',
      autoSave: false,
    });
    expect(docPitu.getNumberOfPages()).toBeGreaterThanOrEqual(1);

    const docEmpty = exportMemberShuPdf({
      rows: [],
      fiscalYear: 2026,
      satkerFilter: 'PITU',
      basisLabel: 'Akrual (Laba Buku Penuh)',
      autoSave: false,
    });
    expect(docEmpty.getNumberOfPages()).toBe(1);
  });

  it('exports Excel (13 columns) and PDF with SHU Kotor, Potong Bon Toko, and SHU Bersih Diterima when includeBonOffset is enabled', async () => {
    const offsetRows: MemberShuPreviewRow[] = [
      {
        ...sampleRows[0],
        remainingStoreCredit: 18_000,
        bonDeduction: 18_000,
        netShuPayable: 717_000,
        remainingBonAfterShu: 0,
      },
      {
        ...sampleRows[1],
        remainingStoreCredit: 0,
        bonDeduction: 0,
        netShuPayable: 1_260_000,
        remainingBonAfterShu: 0,
      },
    ];

    const wb = await exportMemberShuExcel({
      rows: offsetRows,
      fiscalYear: 2026,
      satkerFilter: SATKER_ALL,
      basisLabel: 'Terealisasi Kas (Realized Cash)',
      depositorPct: 25,
      borrowerPct: 30,
      includeBonOffset: true,
      autoSave: false,
    });

    const ws1 = wb.getWorksheet(SHU_SHEET_RECIPIENTS)!;
    const headerRow = ws1.getRow(6);
    const headers = Array.from({ length: 13 }, (_, idx) =>
      String(headerRow.getCell(idx + 1).value)
    );
    expect(headers.slice(9)).toEqual([
      'SHU Kotor (Rp)',
      'Potong Bon Toko (Rp)',
      'SHU Bersih Diterima (Rp)',
      'Tanda Tangan Penerima',
    ]);

    expect(ws1.getRow(7).getCell(10).value).toBe(735_000);
    expect(ws1.getRow(7).getCell(11).value).toBe(18_000);
    expect(ws1.getRow(7).getCell(12).value).toBe(717_000);

    const totalRow1 = ws1.getRow(9);
    expect(totalRow1.getCell(11).value).toEqual({
      formula: 'SUM(K7:K8)',
      result: 18_000,
    });
    expect(totalRow1.getCell(12).value).toEqual({
      formula: 'SUM(L7:L8)',
      result: 1_977_000,
    });

    const ws2 = wb.getWorksheet(SHU_SHEET_SATKER_RECAP)!;
    expect(String(ws2.getRow(6).getCell(9).value)).toBe('Total Potong Bon Toko (Rp)');
    expect(String(ws2.getRow(6).getCell(10).value)).toBe('Total SHU Bersih Diterima (Rp)');

    const doc = exportMemberShuPdf({
      rows: offsetRows,
      fiscalYear: 2026,
      satkerFilter: SATKER_ALL,
      basisLabel: 'Terealisasi Kas (Realized Cash)',
      depositorPct: 25,
      borrowerPct: 30,
      includeBonOffset: true,
      autoSave: false,
    });
    expect(doc.getNumberOfPages()).toBeGreaterThanOrEqual(1);
  });

  it('includes Status Keanggotaan, Potong Sisa Kliring, and Status Penyerahan in Excel and PDF when ex-member rows exist', async () => {
    const mixedRows: MemberShuPreviewRow[] = [
      {
        ...sampleRows[0],
        memberStatus: 'ACTIVE',
        isExMember: false,
        netShuPayable: 735_000,
      },
      {
        ...sampleRows[1],
        memberId: 'm-ex-1',
        nama: 'Siti Keluar Okt',
        memberStatus: 'RESIGNED',
        isExMember: true,
        settlementId: 'set-1',
        settlementDate: '2026-10-15',
        payoutStatus: 'ACCRUED_PAYABLE',
        exMemberPayoutMode: 'ACCRUED_PAYABLE',
        netShuPayable: 1_260_000,
      },
      {
        ...sampleRows[2],
        memberId: 'm-ex-2',
        nama: 'Andi Sisa Kliring',
        memberStatus: 'RESIGNED_DEBT',
        isExMember: true,
        settlementId: 'set-2',
        settlementDate: '2026-09-10',
        activeSisaKliring: 400_000,
        sisaKliringDeduction: 280_000,
        remainingSisaKliringAfterShu: 120_000,
        netShuPayable: 0,
        exMemberPayoutMode: 'OFFSET_TO_DEBT',
      },
    ];

    const wb = await exportMemberShuExcel({
      rows: mixedRows,
      fiscalYear: 2026,
      satkerFilter: SATKER_ALL,
      basisLabel: 'Terealisasi Kas (Realized Cash)',
      depositorPct: 25,
      borrowerPct: 30,
      autoSave: false,
    });

    const ws1 = wb.getWorksheet(SHU_SHEET_RECIPIENTS)!;
    const headers = Array.from({ length: 15 }, (_, idx) =>
      String(ws1.getRow(6).getCell(idx + 1).value)
    );
    expect(headers).toContain('Status Keanggotaan');
    expect(headers).toContain('Potong Sisa Kliring (Rp)');
    expect(headers).toContain('SHU Bersih Diterima (Rp)');
    expect(headers).toContain('Status Penyerahan');

    expect(ws1.getRow(7).getCell(6).value).toBe('Aktif');
    expect(ws1.getRow(7).getCell(14).value).toBe('Lunas');

    expect(ws1.getRow(8).getCell(6).value).toBe('Keluar Okt — Hak SHU Disisihkan');
    expect(ws1.getRow(8).getCell(14).value).toBe('Titipan SHU Belum Diambil');

    expect(ws1.getRow(9).getCell(6).value).toBe('Keluar — Sisa Kliring');
    expect(ws1.getRow(9).getCell(12).value).toBe(280_000);
    expect(ws1.getRow(9).getCell(13).value).toBe(0);
    expect(ws1.getRow(9).getCell(14).value).toBe('Kompensasi Utang');

    const totalRow1 = ws1.getRow(10);
    expect(totalRow1.getCell(12).value).toEqual({
      formula: 'SUM(L7:L9)',
      result: 280_000,
    });
    expect(totalRow1.getCell(13).value).toEqual({
      formula: 'SUM(M7:M9)',
      result: 1_995_000,
    });

    const ws2 = wb.getWorksheet(SHU_SHEET_SATKER_RECAP)!;
    expect(String(ws2.getRow(6).getCell(9).value)).toBe('Total Potong Sisa Kliring (Rp)');
    expect(String(ws2.getRow(6).getCell(11).value)).toBe('Total Titipan SHU Belum Diambil (Rp)');
    expect(ws2.getRow(9).getCell(11).value).toEqual({
      formula: 'SUM(K7:K8)',
      result: 1_260_000,
    });

    const pdfNoBon = exportMemberShuPdf({
      rows: mixedRows,
      fiscalYear: 2026,
      satkerFilter: SATKER_ALL,
      basisLabel: 'Terealisasi Kas (Realized Cash)',
      autoSave: false,
    });
    expect(pdfNoBon.getNumberOfPages()).toBeGreaterThanOrEqual(1);

    const pdfWithBon = exportMemberShuPdf({
      rows: mixedRows.map((r, i) =>
        i === 0 ? { ...r, bonDeduction: 10_000, netShuPayable: 725_000 } : r
      ),
      fiscalYear: 2026,
      satkerFilter: SATKER_ALL,
      basisLabel: 'Terealisasi Kas (Realized Cash)',
      includeBonOffset: true,
      autoSave: false,
    });
    expect(pdfWithBon.getNumberOfPages()).toBeGreaterThanOrEqual(1);
  });
});
