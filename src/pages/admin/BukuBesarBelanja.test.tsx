import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import BukuBesarBelanja from './BukuBesarBelanja';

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
    showAlert: vi.fn()
  }),
}));

// Mock memberService (masterSyncCache 'anggota')
vi.mock('../../services/memberService', () => ({
  getSyncedMembers: vi.fn().mockResolvedValue([
    { id: 'm-1', nama: 'Sertu Budi', nrp: '12345' },
    { id: 'm-2', nama: 'Kopda Joko', nrp: '67890' }
  ])
}));

// Mock shoppingSavingsLedgerService
vi.mock('../../services/shoppingSavingsLedgerService', () => ({
  getShoppingSavingsLedgerBundle: vi.fn().mockResolvedValue({
    summary: {
      totalDeposit: 5000000,
      totalWithdrawal: 1250000,
      currentBalance: 3750000,
      activeMemberCount: 15,
      totalTransactions: 30
    },
    items: [],
    openingBalance: 0,
    totalItems: 0,
    origin: 'D1_LIVE'
  }),
  getSaleDetailByInvoice: vi.fn().mockResolvedValue(null),
  exportShoppingLedgerToExcel: vi.fn().mockResolvedValue(undefined)
}));

describe('BukuBesarBelanja Page Component', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders page layout, header, and action buttons with Option B static markers', () => {
    const html = renderToStaticMarkup(<BukuBesarBelanja />);

    expect(html).toContain('Buku Besar Simpanan Belanja');
    expect(html).toContain('Buku pembantu mutasi saldo simpanan belanja');
    expect(html).toContain('Ekspor Excel (.xlsx)');
    expect(html).toContain('Cetak Rekening Koran');
    expect(html).toContain('Segarkan');

    // Option B: tidak ada wrapper global hardcoded data-origin="D1_LIVE" membungkus seluruh halaman
    expect(html).not.toMatch(/^<div data-testid="admin-layout"><div data-origin="D1_LIVE">/);
    // Judul h1 memiliki data-origin-static="true"
    expect(html).toContain('<h1 data-origin-static="true"');
  });

  it('renders 4 Top KPI Cards with VIRTUAL_COMPUTED DataOriginValue markers', () => {
    const html = renderToStaticMarkup(<BukuBesarBelanja />);

    expect(html).toContain('Total Setoran Masuk');
    expect(html).toContain('Total Belanja Kasir POS');
    expect(html).toContain('Sisa Saldo Mengendap');
    expect(html).toContain('Anggota Pemilik Rekening');

    // Nilai KPI dan subtotal terhitung memakai VIRTUAL_COMPUTED (Ungu Gelap)
    expect(html).toContain('data-origin="VIRTUAL_COMPUTED"');
  });

  it('renders filter bar with Member dropdown, Mutation type, and Date inputs', () => {
    const html = renderToStaticMarkup(<BukuBesarBelanja />);

    expect(html).toContain('Pilih Anggota');
    expect(html).toContain('Semua Anggota');
    expect(html).toContain('Jenis Mutasi');
    expect(html).toContain('Semua Mutasi (Masuk &amp; Keluar)');
    expect(html).toContain('Hanya Belanja Kasir POS (-)');
    expect(html).toContain('Tanggal Mulai');
    expect(html).toContain('Tanggal Selesai');
    expect(html).toContain('Hari Ini');
    expect(html).toContain('Bulan Ini');
    expect(html).toContain('Semua Riwayat');
    expect(html).toContain('Cari nama, NRP, no. struk...');

    // Verifikasi default filter jenis mutasi adalah withdrawal (Hanya Belanja Kasir POS)
    expect(html).toContain('value="withdrawal" selected=""');
  });

  it('renders table headers with data-origin-static="true" for Option B', () => {
    const html = renderToStaticMarkup(<BukuBesarBelanja />);

    expect(html).toContain('<th data-origin-static="true" scope="col"');
    expect(html).toContain('Tanggal &amp; Jam');
    expect(html).toContain('Anggota');
    expect(html).toContain('Jenis Mutasi');
    expect(html).toContain('No. Bukti / Struk');
    expect(html).toContain('Kasir / Petugas');
    expect(html).toContain('Masuk (+)');
    expect(html).toContain('Keluar (-)');
    expect(html).toContain('Saldo Berjalan');
  });

  it('renders initial empty state or loading correctly', () => {
    const html = renderToStaticMarkup(<BukuBesarBelanja />);

    // In static initial render (before useEffect completes), loading spinner is rendered
    expect(html).toContain('Memuat mutasi buku besar belanja...');
  });
});
