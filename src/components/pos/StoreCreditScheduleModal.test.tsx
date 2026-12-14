import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import StoreCreditScheduleModal from './StoreCreditScheduleModal';
import { StoreCreditPlanWithSchedules } from '../../services/storeCreditLedgerService';
import { formatCurrency } from '../../utils/formatCurrency';

// Mock feedback context
vi.mock('../../context/FeedbackContext', () => ({
  useFeedback: () => ({
    showToast: vi.fn(),
    showConfirm: vi.fn(),
    showAlert: vi.fn(),
  }),
}));

// Mock storeCreditLedgerService
vi.mock('../../services/storeCreditLedgerService', async (importOriginal) => {
  const actual: any = await importOriginal();
  return {
    ...actual,
    payStoreCreditInstallment: vi.fn().mockResolvedValue({ success: true, installmentNumber: 2 }),
    cancelStoreCreditInstallment: vi.fn().mockResolvedValue({ success: true }),
  };
});

// Mock flexibleCreditService
vi.mock('../../services/flexibleCreditService', async (importOriginal) => {
  const actual: any = await importOriginal();
  return {
    ...actual,
    getFlexibleCreditDetail: vi.fn().mockResolvedValue(null),
  };
});

describe('StoreCreditScheduleModal Component (Mesin 3 BON_TOKO)', () => {
  const mockPlan: StoreCreditPlanWithSchedules = {
    id: 'fc-bon-123',
    member_id: 'mem-99',
    credit_type: 'BON_TOKO',
    latest_sale_id: 'sale-001',
    previous_unpaid_balance: 500000,
    new_credit_amount: 250000,
    total_consolidated_debt: 750000,
    total_principal_accumulated: 750000,
    total_paid: 250000,
    remaining_balance: 500000,
    tenor_months: 1,
    monthly_installment: 500000,
    status: 'active',
    opened_date: '2026-11-01',
    last_addition_date: '2026-11-16',
    due_date: '2026-12-31',
    addition_count: 2,
    installment_count: 1,
    created_at: '2026-11-16T10:00:00Z',
    updated_at: '2026-11-20T10:00:00Z',
    anggota: {
      id: 'mem-99',
      nama: 'Serma Agus Supriyadi',
      nrp: '98765432',
      satker: 'PITU',
      tanggal_lahir: '1984-04-12',
    },
    additions: [
      {
        seq: 1,
        date: '2026-11-01',
        period: '2026-11',
        amount: 500000,
        prev_rem: 0,
        new_rem: 500000,
        due_date: '2026-11-10',
        ref: 'POS-2611-001',
        notes: 'Belanja sembako awal bulan',
      },
      {
        seq: 2,
        date: '2026-11-16',
        period: '2026-11',
        amount: 250000,
        prev_rem: 500000,
        new_rem: 750000,
        due_date: '2026-12-31',
        ref: 'POS-2611-015',
        notes: 'Belanja tambahan',
        overdue_override: true,
        prev_due: '2026-11-10',
        new_due: '2026-12-31',
        approved_by: 'Admin Budi',
        reason: 'Disetujui potong gaji akhir tahun',
      },
    ],
    installments: [
      {
        installment_number: 1,
        date: '2026-11-20',
        period: '2026-11',
        amount: 250000,
        balance_after: 500000,
        method: 'potong_gaji',
        ref: 'KB2611-0001',
        notes: 'Angsuran pertama',
      },
    ],
    schedules: [],
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('does not render markup when isOpen is false', () => {
    const html = renderToStaticMarkup(
      <StoreCreditScheduleModal
        isOpen={false}
        plan={mockPlan}
        onClose={() => {}}
        onSuccess={() => {}}
      />
    );
    expect(html).toBe('');
  });

  it('does not render markup when plan is null', () => {
    const html = renderToStaticMarkup(
      <StoreCreditScheduleModal
        isOpen={true}
        plan={null}
        onClose={() => {}}
        onSuccess={() => {}}
      />
    );
    expect(html).toBe('');
  });

  it('renders modal header, member identity, and Mesin 3 cycle summary (Akumulasi Utang, Total Terbayar, Sisa Utang, Progres Angsuran, Batas Waktu)', () => {
    const html = renderToStaticMarkup(
      <StoreCreditScheduleModal
        isOpen={true}
        plan={mockPlan}
        onClose={() => {}}
        onSuccess={() => {}}
      />
    );

    expect(html).toContain('Detail Siklus &amp; Angsuran Bon Toko');
    expect(html).toContain('Serma Agus Supriyadi');
    expect(html).toContain('98765432');
    expect(html).toContain('PITU');
    expect(html).toContain('12/04/1984');

    expect(html).toContain('Ringkasan Siklus Bon');
    expect(html).toContain('Akumulasi Utang:');
    expect(html).toContain(formatCurrency(750000));
    expect(html).toContain('Total Terbayar:');
    expect(html).toContain(formatCurrency(250000));
    expect(html).toContain('Sisa Utang:');
    expect(html).toContain(formatCurrency(500000));
    expect(html).toContain('Progres Angsuran:');
    expect(html).toContain('Angsuran ke-1');
    expect(html).toContain('Riwayat Nota:');
    expect(html).toContain('2x Penambahan');
    expect(html).toContain('Batas Waktu:');
    expect(html).toContain('2026-12-31');
  });

  it('renders free-amount Angsuran ke-(n+1) form, Lunasi Penuh, additions history, installments table, and Batalkan Angsuran button', () => {
    const html = renderToStaticMarkup(
      <StoreCreditScheduleModal
        isOpen={true}
        plan={mockPlan}
        onClose={() => {}}
        onSuccess={() => {}}
      />
    );

    // Pembayaran Cepat Angsuran ke-(n+1)
    expect(html).toContain('Pembayaran Cepat — Angsuran ke-2');
    expect(html).toContain('Lunasi Penuh');
    expect(html).toContain('Metode Pembayaran');
    expect(html).toContain('Gaji');
    expect(html).toContain('Tunai');
    expect(html).toContain('Transfer');
    expect(html).toContain('Tanggal Transaksi');
    expect(html).toContain('No. Bukti / Kwitansi');
    expect(html).toContain('Nominal Angsuran (Rp)');

    // Riwayat Penambahan Nota + Overdue Override
    expect(html).toContain('Riwayat Penambahan Bon (2 Nota)');
    expect(html).toContain('POS-2611-001');
    expect(html).toContain('POS-2611-015');
    expect(html).toContain('Overdue Override');
    expect(html).toContain('Admin Budi');
    expect(html).toContain('Disetujui potong gaji akhir tahun');

    // Daftar Angsuran ke-1..ke-n & Batalkan Angsuran
    expect(html).toContain('Daftar Angsuran ke-1 s/d ke-1 (1 Pembayaran)');
    expect(html).toContain('Angsuran ke-1');
    expect(html).toContain('Potong Gaji');
    expect(html).toContain('KB2611-0001');
    expect(html).toContain('Batalkan Angsuran');
  });

  it('renders LUNAS status without active payment form when remaining_balance is 0 while retaining Batalkan Angsuran', () => {
    const paidPlan: StoreCreditPlanWithSchedules = {
      ...mockPlan,
      total_paid: 750000,
      remaining_balance: 0,
      installment_count: 2,
      status: 'paid_off',
      installments: [
        ...(mockPlan.installments || []),
        {
          installment_number: 2,
          date: '2026-12-01',
          period: '2026-12',
          amount: 500000,
          balance_after: 0,
          method: 'tunai',
          ref: 'KB2612-0002',
        },
      ],
    };

    const html = renderToStaticMarkup(
      <StoreCreditScheduleModal
        isOpen={true}
        plan={paidPlan}
        onClose={() => {}}
        onSuccess={() => {}}
      />
    );

    expect(html).toContain('LUNAS');
    expect(html).toContain('Angsuran ke-2');
    expect(html).toContain('Batalkan Angsuran');
    expect(html).not.toContain('Pembayaran Cepat — Angsuran');
    expect(html).not.toContain('Lunasi Penuh');
  });

  it('renders high-contrast dark theme across table header, rows, badges, and inputs', () => {
    const html = renderToStaticMarkup(
      <StoreCreditScheduleModal
        isOpen={true}
        plan={mockPlan}
        onClose={() => {}}
        onSuccess={() => {}}
      />
    );

    expect(html).toContain('bg-slate-900');
    expect(html).toContain('bg-slate-800/95');
    expect(html).toContain('bg-rose-950/90');
    expect(html).toContain('bg-amber-950/90');
    expect(html).not.toMatch(/\bbg-white(?!\/)/);
    expect(html).not.toContain('bg-slate-50');
    expect(html).not.toContain('bg-gray-50');
    expect(html).not.toContain('bg-gray-100');
    expect(html).not.toContain('bg-gray-750');
    expect(html).not.toContain('odd:bg-white');
  });

  it('ensures complete isolation from loan-matrix, loans table, and Gagal Debet terminology', () => {
    const html = renderToStaticMarkup(
      <StoreCreditScheduleModal
        isOpen={true}
        plan={mockPlan}
        onClose={() => {}}
        onSuccess={() => {}}
      />
    );

    expect(html).not.toContain('loan-matrix');
    expect(html).not.toContain('/admin/loan-matrix');
    expect(html).not.toContain('Matriks Pinjaman');
    expect(html).not.toContain('Gagal Debet');
    expect(html).toContain('Detail Siklus &amp; Angsuran Bon Toko');
    expect(html).toContain('kredit bon toko');
  });
});
