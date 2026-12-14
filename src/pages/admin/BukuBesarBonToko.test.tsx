import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import BukuBesarBonToko from './BukuBesarBonToko';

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
});
