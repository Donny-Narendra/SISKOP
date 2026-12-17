import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import BukuBesarBonToko from './BukuBesarBonToko';
import bukuBesarBonTokoRawSource from './BukuBesarBonToko.tsx?raw';
import {
  buildStoreCreditSummaryFromCycles,
  buildStoreCreditLedgerFromCycles,
} from '../../services/storeCreditLedgerService';
import { getDataOrigin, markDataOrigin } from '../../utils/dataOrigin';
import type { FlexibleCreditRecord } from '../../services/flexibleCreditService';

// Mock layout
vi.mock('../../components/layout/AdminLayout', () => ({
  default: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="admin-layout">{children}</div>
  ),
}));

// Mock FeedbackContext
vi.mock('../../context/FeedbackContext', () => ({
  useFeedback: () => ({
    showToast: vi.fn(),
    showConfirm: vi.fn(),
    showAlert: vi.fn(),
  }),
}));

// Mock apiClient
vi.mock('../../lib/apiClient', () => ({
  apiFetch: vi.fn().mockResolvedValue({
    members: [
      { id: 'm-1', nama: 'Sertu Budi', nrp: '12345' },
      { id: 'm-2', nama: 'Kopda Joko', nrp: '67890' },
    ],
  }),
}));

// Mock storeCreditLedgerService
vi.mock('../../services/storeCreditLedgerService', async (importOriginal) => {
  const actual: any = await importOriginal();
  return {
    ...actual,
    getStoreCreditSummary: vi.fn().mockResolvedValue({
      totalCreditSales: 2500000,
      totalPaid: 1000000,
      outstandingDebt: 1500000,
      activeDebtorCount: 3,
      totalTransactions: 12,
    }),
    getStoreCreditLedger: vi.fn().mockResolvedValue({ items: [], summary: {}, totalItems: 0 }),
    getAllStoreCreditCycles: vi.fn().mockResolvedValue([]),
    exportStoreCreditToExcel: vi.fn().mockResolvedValue(undefined),
    exportStoreCreditBillingBySatkerExcel: vi.fn().mockResolvedValue(undefined),
    getMemberActiveDebt: vi.fn().mockResolvedValue(500000),
    getMembersWithDebt: vi.fn().mockResolvedValue([]),
    settleStoreCredit: vi.fn().mockResolvedValue({ id: 'scp-1' }),
    payStoreCreditInstallment: vi.fn().mockResolvedValue({ success: true, installmentNumber: 2 }),
    syncUnrecordedStoreCreditPaymentsToCashFlow: vi.fn().mockResolvedValue({ syncedCount: 0 }),
    getActiveStoreCreditPlans: vi.fn().mockResolvedValue([]),
    payStoreCreditSchedule: vi.fn().mockResolvedValue({ success: true, scheduleId: 's-2' }),
  };
});

// Mock flexibleCreditService
vi.mock('../../services/flexibleCreditService', async (importOriginal) => {
  const actual: any = await importOriginal();
  return {
    ...actual,
    getSyncedActiveFlexibleCredits: vi.fn().mockResolvedValue([]),
    getFlexibleCreditDetail: vi.fn().mockResolvedValue(null),
  };
});

// Mock shoppingSavingsLedgerService
vi.mock('../../services/shoppingSavingsLedgerService', () => ({
  getSaleDetailByInvoice: vi.fn().mockResolvedValue(null),
}));

describe('BukuBesarBonToko Page Component', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders page layout, header title, and Mesin 3 action buttons without Gagal Debet terminology', () => {
    const html = renderToStaticMarkup(<BukuBesarBonToko />);

    expect(html).toContain('Buku Besar Bon Toko (Piutang Kasir)');
    expect(html).toContain('Bayar Angsuran Bon');
    expect(html).toContain('Siklus &amp; Angsuran ke-n');
    expect(html).toContain('Ekspor Excel (.xlsx)');
    expect(html).toContain('Cetak Rekening Bon');
    expect(html).toContain('Segarkan');
    expect(html).not.toContain('Catat Pelunasan Bon');
    expect(html).not.toContain('Gagal Debet');
  });

  it('renders 4 Top KPI Cards correctly', () => {
    const html = renderToStaticMarkup(<BukuBesarBonToko />);

    expect(html).toContain('Sisa Piutang Bon Belum Lunas');
    expect(html).toContain('Realisasi Pelunasan Masuk');
    expect(html).toContain('Total Belanja Bon Kumulatif');
    expect(html).toContain('Anggota Berutang Aktif');
  });

  it('renders filter bar with Member selector, Status filter, and Date inputs', () => {
    const html = renderToStaticMarkup(<BukuBesarBonToko />);

    expect(html).toContain('Pilih Anggota');
    expect(html).toContain('Semua Anggota');
    expect(html).toContain('Status Tagihan');
    expect(html).toContain('Semua Status Tagihan');
    expect(html).toContain('Belum Lunas / Tertunggak');
    expect(html).toContain('Hanya Tagihan Lunas');
    expect(html).toContain('Tanggal Mulai');
    expect(html).toContain('Tanggal Selesai');
    expect(html).toContain('Hari Ini');
    expect(html).toContain('Bulan Ini');
    expect(html).toContain('Semua Riwayat');
    expect(html).toContain('Cari nama, NRP, no. struk, bukti bayar...');
  });

  it('renders Mesin 3 table columns (Akumulasi Utang, Total Terbayar, Sisa Utang, Progres Angsuran, Batas Waktu)', () => {
    const html = renderToStaticMarkup(<BukuBesarBonToko />);

    expect(html).toContain('Daftar Siklus Piutang Bergulir Bon Toko');
    expect(html).toContain('No');
    expect(html).toContain('Anggota');
    expect(html).toContain('Akumulasi Utang');
    expect(html).toContain('Total Terbayar');
    expect(html).toContain('Sisa Utang');
    expect(html).toContain('Progres Angsuran');
    expect(html).toContain('Batas Waktu');
    expect(html).toContain('Status');
    expect(html).toContain('Aksi');
    expect(html).not.toContain('Jadwal Angsuran Bon Toko (Potong Gaji)');
    expect(html).not.toContain('Gagal Debet');
  });

  it('renders loading state on initial render', () => {
    const html = renderToStaticMarkup(<BukuBesarBonToko />);

    expect(html).toContain('Memuat siklus buku besar bon toko...');
  });

  it('renders tab switcher for Siklus & Angsuran Bon Toko and Mutasi Buku Besar Bon', () => {
    const html = renderToStaticMarkup(<BukuBesarBonToko />);

    expect(html).toContain('Siklus &amp; Angsuran Bon Toko');
    expect(html).toContain('Mutasi Buku Besar Bon');
  });

  it('renders cycle scope filter toggles (Siklus Aktif, Siklus Lunas, Semua Siklus)', () => {
    const html = renderToStaticMarkup(<BukuBesarBonToko />);

    expect(html).toContain('Siklus Aktif');
    expect(html).toContain('Siklus Lunas');
    expect(html).toContain('Semua Siklus');
  });

  it('maintains complete isolation from loan matrix, loans table, and Gagal Debet terminology', () => {
    const html = renderToStaticMarkup(<BukuBesarBonToko />);

    expect(html).not.toContain('/admin/loan-matrix');
    expect(html).not.toContain('Matriks Pinjaman');
    expect(html).not.toContain('Gagal Debet');
  });

  it('renders Filter Satker dropdown and Ekspor Tagihan Bon (.xlsx) button', () => {
    const html = renderToStaticMarkup(<BukuBesarBonToko />);

    expect(html).toContain('data-testid="bon-toko-satker-filter"');
    expect(html).toContain('Filter Satker');
    expect(html).toContain('data-testid="export-bon-satker-btn"');
    expect(html).toContain('Ekspor Tagihan Bon (.xlsx)');
  });

  it('tidak memanggil GET /api/members mentah dan menerapkan pewarnaan 3 lapisan Opsi B', () => {
    const html = renderToStaticMarkup(<BukuBesarBonToko />);
    expect(html).toContain('data-origin-static="true"');
    expect(html).toContain('data-origin="VIRTUAL_COMPUTED"');
    expect(bukuBesarBonTokoRawSource).not.toContain("'/api/members'");
    expect(bukuBesarBonTokoRawSource).toContain('getSyncedMembers');
    expect(bukuBesarBonTokoRawSource).toContain("getServerSyncVersions(['anggota', 'flexible_credits'])");
    expect(bukuBesarBonTokoRawSource).toContain('buildStoreCreditSummaryFromCycles');
    expect(bukuBesarBonTokoRawSource).toContain('buildStoreCreditLedgerFromCycles');
  });

  it('menghitung summary & ledger siklus ACTIVE di memori dari cache flexible_credits sambil mempertahankan DataOrigin', () => {
    const cachedCycle = markDataOrigin<FlexibleCreditRecord>(
      {
        id: 'fc-bon-1',
        member_id: 'm-1',
        credit_type: 'BON_TOKO',
        status: 'ACTIVE',
        total_principal_accumulated: 300000,
        total_paid: 100000,
        remaining_balance: 200000,
        opened_date: '2026-12-01',
        last_addition_date: '2026-12-05',
        due_date: '2027-01-05',
        is_overdue: false,
        addition_count: 1,
        installment_count: 1,
        closed_at: null,
        additions: [
          {
            seq: 1,
            date: '2026-12-01',
            period: '2026-12',
            amount: 300000,
            ref: 'POS-001',
            due_date: '2027-01-05',
            notes: 'Belanja Sembako',
          },
        ],
        installments: [
          {
            installment_number: 1,
            date: '2026-12-10',
            period: '2026-12',
            amount: 100000,
            balance_after: 200000,
            method: 'potong_gaji',
            ref: 'ANG-001',
            notes: 'Angsuran ke-1',
          },
        ],
        monthly_summary: {},
        yearly_summary: {},
        member_nama: 'Sertu Budi',
        member_nrp: '12345',
        member_satker: 'STAF',
      },
      'INDEXEDDB_CACHE'
    );

    const summary = buildStoreCreditSummaryFromCycles([cachedCycle]);
    expect(summary).toEqual({
      totalCreditSales: 300000,
      totalPaid: 100000,
      outstandingDebt: 200000,
      activeDebtorCount: 1,
      totalTransactions: 2,
    });

    const ledger = buildStoreCreditLedgerFromCycles([cachedCycle]);
    expect(ledger.items).toHaveLength(2);
    expect(ledger.items[0].source_type).toBe('sale');
    expect(ledger.items[0].running_debt).toBe(300000);
    expect(ledger.items[1].source_type).toBe('payment');
    expect(ledger.items[1].running_debt).toBe(200000);
    expect(getDataOrigin(ledger.items[0])).toBe('INDEXEDDB_CACHE');
    expect(getDataOrigin(ledger.items[1])).toBe('INDEXEDDB_CACHE');
  });
});
