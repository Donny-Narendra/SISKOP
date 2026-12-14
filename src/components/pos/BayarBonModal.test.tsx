import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import BayarBonModal from './BayarBonModal';

// Mock feedback context
vi.mock('../../context/FeedbackContext', () => ({
  useFeedback: () => ({
    showToast: vi.fn(),
    showConfirm: vi.fn(),
    showAlert: vi.fn(),
  }),
}));

// Mock storeCreditLedgerService
vi.mock('../../services/storeCreditLedgerService', () => ({
  payStoreCreditInstallment: vi.fn().mockResolvedValue({ success: true, installmentNumber: 3 }),
  getMemberUnpaidStoreCreditSummary: vi.fn().mockResolvedValue({
    unpaidBalance: 150000,
    activePlan: null,
    existingTenor: 1,
    existingMonthlyInstallment: 150000,
  }),
  getMembersWithDebt: vi.fn().mockResolvedValue([
    { id: 'm-1', nama: 'Sertu Budi', nrp: '12345', debt: 150000 },
    { id: 'm-2', nama: 'Kopda Joko', nrp: '67890', debt: 85000 },
  ]),
}));

describe('BayarBonModal Component', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders nothing when isOpen is false', () => {
    const html = renderToStaticMarkup(
      <BayarBonModal
        isOpen={false}
        onClose={vi.fn()}
        onSuccess={vi.fn()}
      />
    );
    expect(html).toBe('');
  });

  it('renders modal dialog with Angsuran ke-n header, free-amount input, due_date badge, and payment methods', () => {
    const html = renderToStaticMarkup(
      <BayarBonModal
        isOpen={true}
        onClose={vi.fn()}
        onSuccess={vi.fn()}
        initialMemberId="m-1"
        initialCreditId="fc-bon-1"
        initialMemberName="Sertu Budi (12345)"
        initialDebtAmount={150000}
        initialDueDate="2026-01-10"
        initialInstallmentCount={2}
        initialReceiptNo="TRX-20261105-001"
      />
    );

    expect(html).toContain('Catat Pelunasan Bon Toko');
    expect(html).toContain('Pembayaran Angsuran ke-3 Piutang Belanja Kasir Anggota');
    expect(html).toContain('Sertu Budi (12345)');
    expect(html).toContain('Total Sisa Bon Tertunggak:');
    expect(html).toContain('Angsuran ke-3');
    expect(html).toContain('Batas Waktu:');
    expect(html).toContain('2026-01-10');
    expect(html).toContain('Overdue');
    expect(html).toContain('Nominal Pelunasan (Rp) — Bebas');
    expect(html).toContain('Metode Pembayaran');
    expect(html).toContain('Potong Gaji');
    expect(html).toContain('Tunai Kasir');
    expect(html).toContain('Transfer Bank');
    expect(html).toContain('Tanggal Pembukuan');
    expect(html).toContain('Nomor Bukti / Referensi');
    expect(html).toContain('Catatan / Keterangan');
    expect(html).toContain('Simpan Pelunasan');
    expect(html).not.toContain('Gagal Debet');
  });

  it('renders quick action button Lunasi Penuh for free-amount full settlement', () => {
    const html = renderToStaticMarkup(
      <BayarBonModal
        isOpen={true}
        onClose={vi.fn()}
        onSuccess={vi.fn()}
        initialMemberId="m-1"
        initialDebtAmount={150000}
      />
    );

    expect(html).toContain('Angsuran ke-1');
    expect(html).toContain('Lunasi Penuh');
    expect(html).not.toContain('Lunasi Semua');
    expect(html).not.toContain('Gagal Debet');
  });
});
